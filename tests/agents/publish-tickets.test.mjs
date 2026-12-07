import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPublishTickets } from '../../scripts/agents/publish-tickets.mjs';

async function workspace(t, tickets) {
  const root = await mkdtemp(join(tmpdir(), 'publish-tickets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '--initial-branch=main'], { cwd: root }).status, 0);
  await writeFile(join(root, 'publication-targets.json'), JSON.stringify({ schemaVersion: 1, submission: { remote: 'submission', base: 'development' } }));
  await mkdir(join(root, 'specs/example/tickets'), { recursive: true });
  await copyFile(new URL('./fixtures/sdd-sample/spec.md', import.meta.url), join(root, 'specs/example/spec.md'));
  for (const [nn, blockers, status] of tickets) {
    await writeFile(
      join(root, `specs/example/tickets/${nn}-ticket.md`),
      `# ${nn}: Deliver ${nn}\r\n\r\n**What to build:** Useful behavior.\r\n\r\n**Blocked by:** ${blockers}\r\n\r\n**Status:** ${status}\r\n\r\n- [ ] Works\r\n`,
    );
  }
  return root;
}

function github() {
  const issues = new Map();
  const edges = new Map();
  const created = [];
  const posts = [];
  const commands = [];
  const execute = (binary, args) => {
    commands.push(args);
    if (binary === 'git') return `https://github.com/${args[2] === 'origin' ? 'example/public' : 'course/private'}.git`;
    assert.equal(binary, 'gh');
    const repo = args[args.indexOf('--repo') + 1];
    if (args[0] === 'repo') return JSON.stringify({ nameWithOwner: args[2], visibility: args[2] === 'example/public' ? 'PUBLIC' : 'PRIVATE', viewerPermission: 'WRITE', hasIssuesEnabled: true });
    if (args[0] === 'label') return '';
    if (args[0] === 'api') {
      const endpoint = args.find(arg => arg.startsWith('repos/'));
      const match = endpoint.match(/^repos\/(.+?)\/(issues|labels)(?:\/(\d+))?/);
      const [, repository, resource, number] = match;
      const list = issues.get(repository) ?? [];
      if (endpoint.includes('blocked_by')) {
        const key = repository + '/' + number;
        if (args.includes('DELETE')) {
          edges.set(
            key,
            (edges.get(key) ?? []).filter(edge => edge.id !== Number(endpoint.split('/').at(-1))),
          );
          return '';
        }
        if (args.includes('POST')) {
          const id = Number(args.at(-1).split('=')[1]);
          edges.set(key, [...(edges.get(key) ?? []), { id }]);
          posts.push({ key, id });
          return '';
        }
        return JSON.stringify([[], edges.get(key) ?? []]);
      }
      if (number) return JSON.stringify(list.find(issue => issue.number === Number(number)));
      return JSON.stringify([resource === 'labels' ? [{ name: 'needs-triage' }, { name: 'ready-for-agent' }] : list]);
    }
    const list = issues.get(repo) ?? [];
    issues.set(repo, list);
    if (args[1] === 'create') {
      const number = list.length + 1;
      const issue = {
        number,
        id: number + (repo === 'example/public' ? 100 : 1000),
        html_url: `https://github.com/${repo}/issues/${number}`,
        state: 'open',
        labels: args.includes('--label') ? [{ name: args[args.indexOf('--label') + 1] }] : [],
        body: readFileSync(args[args.indexOf('--body-file') + 1], 'utf8'),
      };
      list.push(issue);
      created.push(issue.body.match(/ticket file: `([^`]+)/)[1]);
      return issue.html_url;
    }
    const issue = list.find(item => item.number === Number(args[2]));
    if (args.includes('--body-file')) issue.body = readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
    if (args.includes('--add-label')) issue.labels.push({ name: args[args.indexOf('--add-label') + 1] });
    for (let i = 0; i < args.length; i++) if (args[i] === '--remove-label') issue.labels = issue.labels.filter(label => label.name !== args[i + 1]);
    return '';
  };
  return { execute, issues, edges, created, posts, commands };
}

const argsFor = root => ['--feature', 'specs/example', '--key-prefix', 'example', '--root', root];

test('publishes CRLF tickets in dependency order with stable keys and both URLs', async t => {
  const root = await workspace(t, [
    ['01', '02', 'pending-dependencies'],
    ['02', 'None (can start immediately)', 'done'],
  ]);
  const client = github();
  const result = await runPublishTickets(argsFor(root), client);
  assert.deepEqual(
    result.map(ticket => ticket.key),
    ['example-02', 'example-01'],
  );
  assert.deepEqual(client.created, ['specs/example/tickets/02-ticket.md', 'specs/example/tickets/02-ticket.md', 'specs/example/tickets/01-ticket.md', 'specs/example/tickets/01-ticket.md']);
  assert.equal(result[1].primary.url, 'https://github.com/example/public/issues/2');
  assert.equal(result[1].submission.url, 'https://github.com/course/private/issues/2');
  assert.deepEqual(result[1].blockers, ['02']);
  assert.match([...client.issues.values()][0][1].body, /Useful behavior\.[\s\S]*- \[ \] Works/);
});

test('readiness uses file status and blockers and removes stale triage labels', async t => {
  const root = await workspace(t, [
    ['01', 'None', 'done'],
    ['02', 'None', 'in-progress'],
    ['03', '01', 'pending-dependencies'],
    ['04', '01, 02', 'pending-dependencies'],
    ['05', '04', 'done'],
    ['06', '04', 'in-progress'],
  ]);
  const client = github();
  const result = await runPublishTickets(argsFor(root), client);
  assert.deepEqual(
    result.map(ticket => ticket.label),
    [null, null, 'ready-for-agent', null, null, null],
  );
  for (const list of client.issues.values()) {
    assert.deepEqual(list[3].labels, []);
    list[3].labels = triageNames.map(name => ({ name }));
  }
  await runPublishTickets(argsFor(root), client);
  for (const list of client.issues.values()) assert.deepEqual(list[3].labels, []);
});

const triageNames = ['needs-triage', 'needs-info', 'ready-for-agent', 'ready-for-human', 'wontfix'];

test('native blocked_by edges exist on both repositories and retries skip existing edges', async t => {
  const root = await workspace(t, [
    ['01', 'None', 'done'],
    ['02', '01', 'pending-dependencies'],
  ]);
  const client = github();
  await runPublishTickets(argsFor(root), client);
  assert.deepEqual(client.posts, [
    { key: 'example/public/2', id: 101 },
    { key: 'course/private/2', id: 1001 },
  ]);
  await runPublishTickets(argsFor(root), client);
  assert.equal(client.posts.length, 2);
  assert.equal([...client.issues.values()].flat().length, 4);
});

test('dry-run reports readiness and graph without any executor calls or receipts', async t => {
  const root = await workspace(t, [
    ['01', 'None', 'in-progress'],
    ['02', '01', 'pending-dependencies'],
  ]);
  const result = await runPublishTickets([...argsFor(root), '--dry-run'], {
    execute() {
      assert.fail('dry-run executed a command');
    },
  });
  assert.deepEqual(result, [
    { key: 'example-01', file: 'specs/example/tickets/01-ticket.md', primary: null, submission: null, label: null, blockers: [] },
    { key: 'example-02', file: 'specs/example/tickets/02-ticket.md', primary: null, submission: null, label: null, blockers: ['01'] },
  ]);
  assert.equal(existsSync(join(root, '.agent-work')), false);
});

test('unknown blockers, cycles and duplicate ticket identities fail before publication', async t => {
  for (const [tickets, message] of [
    [[['01', '02', 'pending-dependencies']], /UNKNOWN_BLOCKER/],
    [
      [
        ['01', '02', 'pending-dependencies'],
        ['02', '01', 'pending-dependencies'],
      ],
      /DEPENDENCY_CYCLE/,
    ],
  ]) {
    const root = await workspace(t, tickets);
    await assert.rejects(
      runPublishTickets(argsFor(root), {
        execute() {
          assert.fail('invalid graph executed a command');
        },
      }),
      message,
    );
  }
  const root = await workspace(t, [['01', 'None', 'done']]);
  await copyFile(join(root, 'specs/example/tickets/01-ticket.md'), join(root, 'specs/example/tickets/01-duplicate.md'));
  await assert.rejects(
    runPublishTickets(argsFor(root), {
      execute() {
        assert.fail('duplicate tickets executed a command');
      },
    }),
    /DUPLICATE_TICKET_ID/,
  );
});

test('invalid ledger publishes nothing, including invalid spec, status, blockers and premature ready', async t => {
  for (const [file, before, after, code] of [
    ['spec.md', '## Solution', '## Removed', 'MISSING_SPEC_SECTION'],
    ['tickets/01-ticket.md', 'ready-for-agent', '`done`', 'INVALID_TICKET_STATUS'],
    ['tickets/02-ticket.md', '**Blocked by:** 01', '**Blocked by:** 01 (was 05)', 'MALFORMED_BLOCKERS'],
    ['tickets/02-ticket.md', 'pending-dependencies', 'ready-for-agent', 'PREMATURE_READY'],
  ]) {
    const root = await workspace(t, [
      ['01', 'None', 'ready-for-agent'],
      ['02', '01', 'pending-dependencies'],
    ]);
    const path = join(root, 'specs/example', file);
    await writeFile(path, readFileSync(path, 'utf8').replace(before, after));
    const calls = [];
    const client = github();
    await assert.rejects(
      runPublishTickets(argsFor(root), {
        execute: (...args) => {
          calls.push(args);
          return client.execute(...args);
        },
      }),
      new RegExp(code),
    );
    assert.deepEqual(calls, []);
    assert.equal(existsSync(join(root, '.agent-work')), false);
  }
});

test('publication deletes dropped blocked_by edges on both repositories', async t => {
  const root = await workspace(t, [
    ['01', 'None', 'done'],
    ['02', '01', 'pending-dependencies'],
  ]);
  const client = github();
  await runPublishTickets(argsFor(root), client);
  const path = join(root, 'specs/example/tickets/02-ticket.md');
  await writeFile(path, readFileSync(path, 'utf8').replace('**Blocked by:** 01', '**Blocked by:** None'));
  await runPublishTickets(argsFor(root), client);
  assert.deepEqual(client.edges.get('example/public/2'), []);
  assert.deepEqual(client.edges.get('course/private/2'), []);
});

test('unlabelled tickets never add or remove needs-triage during publication or retry', async t => {
  const root = await workspace(t, [['01', 'None', 'in-progress']]);
  const client = github();
  await runPublishTickets(argsFor(root), client);
  await runPublishTickets(argsFor(root), client);
  assert.deepEqual(
    [...client.issues.values()].map(list => list[0].labels),
    [[], []],
  );
  assert.equal(
    client.commands.some(args => args[0] === 'issue' && args.includes('needs-triage')),
    false,
  );
});

test('dry-run includes three-digit ticket numbers from the validated ledger', async t => {
  const tickets = Array.from({ length: 100 }, (_, index) => [String(index + 1).padStart(2, '0'), 'None', 'done']);
  const root = await workspace(t, tickets);
  const result = await runPublishTickets([...argsFor(root), '--dry-run'], {
    execute() {
      assert.fail('dry-run executed a command');
    },
  });
  assert.equal(result.length, 100);
  assert.equal(result.at(-1).key, 'example-100');
});
