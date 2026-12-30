/** Controlled model and check boundaries for one real Studio task with staged edits. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, realpathSync, readFileSync } from 'node:fs';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { instruction, proposal, assignment } from './investigator.fixture.ts';
import { source, change, objectives } from './parallel-schedule.fixture.ts';
import { combinedCheck } from './parallel-repair.fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';
import type { RepairOwner } from '../../../src/runtime/task-pipeline.ts';

export const first = change('a', source),
  combined = change('b', first),
  corrected = change('d', combined);
interface Options {
  single?: boolean;
  cancel?: () => Promise<void>;
  failFinal?: boolean;
  stale?: boolean;
  observe?(role: string): Promise<void>;
}
interface Fixture {
  readonly url: string;
  readonly head: string;
  readonly directory: string;
  readonly events: string[];
  readonly checks: string[];
  readonly diffs: string[];
  readonly policy: { permitted(): boolean; checkpoint?(phase: string): void };
  git(...args: string[]): string;
  state(): unknown[];
  laterEdit(): void;
  restart(): Promise<void>;
  close(): Promise<void>;
}
export async function parallelDelivery(options: Options = {}): Promise<Fixture> {
  const f = await captureFixture();
  const { git, save, directory } = f,
    root = realpathSync.native(f.root);
  save('main.py', source);
  mkdirSync(join(root, 'tests'));
  save('tests/test_main.py', 'from main import valid\nassert valid(30)\n');
  git('add', '.');
  f.commit();
  git('branch', '-M', 'main');
  const head = git('rev-parse', 'HEAD');
  git('branch', 'unrelated');
  save('note.py', 'captured = 1\n');
  git('add', 'note.py');
  const grant = join(realpathSync.native(f.base), 'grant.json');
  writeFileSync(
    grant,
    JSON.stringify({
      root,
      tree: git('write-tree'),
      source: 'main.py',
      test: 'tests/test_main.py',
      reads: [],
      instruction,
      approved: true,
      freeOnly: true,
      calls: 12,
      image: 'sha256:' + 'a'.repeat(64),
      model: 'openai/gpt-oss-120b',
    }),
  );
  const events: string[] = [],
    checks: string[] = [],
    diffs: string[] = [];
  const both = Promise.withResolvers<boolean>(),
    checkedFirst = Promise.withResolvers<boolean>();
  const policy: Fixture['policy'] = { permitted: () => true };
  const owners = liveOwners(
    directory,
    { STUDIO_LIVE_REVIEW: grant, GROQ_API_KEY: 'CONTROL_KEY', STUDIO_INVESTIGATOR: '1', STUDIO_ASSIGNMENT_WORKTREES: '1', STUDIO_LOCAL_DELIVERY: '1' },
    {
      async check(phase, files) {
        const text = files['main.py'];
        assert.ok(text);
        checks.push(text);
        if (phase === 'candidate' && text === first) checkedFirst.resolve(true);
        if (options.failFinal && text === corrected && checks.filter(check => check === corrected).length > 1) return false;
        return phase === 'candidate' && combinedCheck(text);
      },
      async fetch(_, init) {
        const { model, messages } = JSON.parse(String(init?.body));
        const user = JSON.parse(messages[1].content),
          { role } = user;
        const file = (path: string) => user.files.find((item: { path: string }) => item.path === path).text;
        let content: unknown;
        if (role === 'investigator') {
          events.push(role);
          content = {
            ...proposal,
            executionPlan: (options.single ? (['a'] as const) : (['a', 'b'] as const)).map(id => ({
              ...assignment,
              id,
              objective: objectives[id],
              independentOf: options.single ? [] : [id === 'a' ? 'b' : 'a'],
            })),
          };
        } else if (role === 'coder') {
          // A single coder receives the approved fix directly without a scheduler envelope.
          const id = options.single ? 'a' : user.assignment.id;
          assert.ok(id === 'a' || id === 'b');
          const correction = user.assignment?.correction;
          events.push(correction ? 'correction' : id);
          const text = file('main.py');
          if (!correction) {
            assert.equal(text, source);
            // Neither writer can complete alone, and B cannot win the first integration.
            if (!options.single) {
              if (id === 'a') assert.ok(await both.promise);
              else {
                await options.observe?.('writers');
                await options.cancel?.();
                both.resolve(true);
                if (!options.cancel) assert.ok(await checkedFirst.promise);
              }
            }
            content = { replacement: change(id, text) };
          } else {
            assert.equal(correction.reason, 'combined-failure');
            assert.equal(text, first);
            content = { replacement: change('d', change('b', text)) };
          }
        } else {
          assert.ok(role === 'standards' || role === 'spec');
          events.push(role);
          diffs.push(file('review/diff.patch'));
          await options.observe?.(role);
          content = { status: 'accepted', findings: [] };
        }
        return Response.json({ model, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 80, completion_tokens: 15, total_tokens: 95 } });
      },
    },
  );
  assert.ok(owners);
  const launch = () =>
    startWorkspaceUiServer({
      port: 0,
      standalone: true,
      token,
      uc02TargetUrl: 'http://127.0.0.1:1',
      studio: {
        projects: {
          directory,
          pick: async () => root,
          repairOwners: {
            resolve(id): RepairOwner | undefined {
              const owner = owners.resolve(id);
              if (!owner?.assignment?.parallel || !owner.review) return owner;
              const review = owner.review;
              return {
                ...owner,
                assignment: { ...owner.assignment, parallel: { ...owner.assignment.parallel, timeoutMs: 3600000 } },
                review: {
                  ...review,
                  policy(candidate) {
                    const policy = review.policy(candidate);
                    // A changed review policy must invalidate an otherwise successful pair of verdicts.
                    return policy && options.stale ? { ...policy, readMs: policy.readMs + 1 } : policy;
                  },
                },
              };
            },
          },
          localDelivery: policy,
        },
      },
    });
  let server = await launch();
  const timeout = setTimeout(() => {
    both.resolve(false);
    checkedFirst.resolve(false);
  }, 240000);
  return {
    head,
    directory,
    events,
    checks,
    diffs,
    policy,
    git,
    get url() {
      return server.url;
    },
    state: () => [...f.state(), readFileSync(join(root, 'note.py')), git('rev-parse', 'unrelated')],
    laterEdit: () => save('note.py', 'later = 2\n'),
    async restart() {
      await server.close();
      server = await launch();
    },
    async close() {
      clearTimeout(timeout);
      both.resolve(false);
      checkedFirst.resolve(false);
      await server.close();
      await f.close();
    },
  };
}
