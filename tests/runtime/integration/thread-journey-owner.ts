import type { RepairConfig } from '../../../src/runtime/issue-pilot-repair.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03/identity.ts';
import { assignmentObjective } from '../../../src/runtime/specialist-commentary.ts';
export function journeyOwner(mode: string, effects: string[]): ReturnType<typeof ownerFixture> {
  return ownerFixture(mode, effects);
}
function ownerFixture(mode: string, effects: string[]) {
  const release = Promise.withResolvers<undefined>(),
    finish = Promise.withResolvers<undefined>(),
    decisions: Record<string, unknown>[] = [];
  const milestones: { kind: string; summary: string; outcome: string }[] = [];
  const add = (kind: string, summary = kind, outcome = 'success') => milestones.push({ kind, summary, outcome });
  let version = 0,
    digest = '',
    ref = '';
  const identity = { id: 'experiment', taskId: 'task', runId: 'run' };
  const config: Pick<RepairConfig, 'execute' | 'receipt' | 'confirmResume' | 'permitsRevision' | 'revisionAvailable'> = {
    revisionAvailable: async () => true,
    permitsRevision: feedback => feedback !== 'blocked',
    async execute(c, _signal, observe) {
      effects.push(c.kind);
      const { kind, request } = c;
      const send = (update: unknown) => observe?.({ ...identity, update });
      const assign = (role: 'investigator' | 'coder' | 'reviewer', index: number) =>
        send({
          runId: 'run',
          eventId: 'run:assign:' + index + ':' + role,
          role: 'runtime',
          turn: 0,
          transition: index === 1 ? 'assignment_start' : 'handoff',
          confirmedOutcome: true,
          text: assignmentObjective(role, index !== 1),
        });
      let status = 'waiting-approval';
      const snapshot = () => ({
        ...identity,
        status,
        version: ++version,
        submission: { repositoryId: c.report.repositoryId, checkSetId: 'pytest' },
        milestones: [...milestones],
        diff: { patch: status === 'completed' ? '-discount twice\n+discount once' : '', changedFiles: ['orders.py'] },
      });
      if (kind === 'start') {
        if (mode === 'foreign-first')
          observe?.({
            id: 'foreign-experiment',
            taskId: 'foreign-task',
            runId: 'foreign-run',
            update: {
              runId: 'foreign-run',
              eventId: 'foreign-run:assign:1:investigator',
              role: 'runtime',
              turn: 0,
              transition: 'assignment_start',
              confirmedOutcome: true,
              text: assignmentObjective('investigator', false),
            },
          });
        assign('investigator', 1);
        if (mode === 'live') {
          await release.promise;
          const turn = { role: 'investigator', eventId: 'run:preview:1:1:investigator', assignment: 1, turn: 1, runId: 'run' };
          send({ ...turn, specialistTurn: 'start' });
          send({ ...turn, preview: true, revision: 14, text: 'I will inspect' });
          await finish.promise;
        }
        add('investigation_completed', 'Baseline reproduced and test protection digest computed');
        if (mode === 'rate') {
          status = 'failed';
          add('task_failed', '429 rate limit', 'failure');
          return { experiment: snapshot() };
        }
      } else {
        decisions.push(request);
        if (kind === 'decision') {
          ref = 'event-' + version;
          add(request['decision'] === 'approve' ? 'plan_approved' : 'plan_rejected');
          return { experiment: snapshot(), decision: { eventRef: ref, outcome: 'ok', expectedTaskVersion: version, expectedControlVersion: version } };
        }
        assign('coder', version);
        if (kind === 'revise' || (mode === 'revision' && version === 2)) add('replan_triggered');
        else {
          add('patch_applied');
          add('verification_completed', 'All verification checks passed');
          assign('reviewer', version + 1);
          add('review_completed', 'Reviewer accepted patch');
          add('task_completed', 'Task completed with current evidence');
          status = 'completed';
          const experiment = snapshot();
          digest = computeCanonicalSha256(experiment);
          return { experiment };
        }
      }
      const action = version ? 'Remove duplicate handler' : 'Apply SAVE10 once';
      add('plan_proposed', action);
      const experiment = snapshot();
      if (mode === 'incomplete') return { experiment, approval: { text: 'Proceed', presentationDigest: computeCanonicalSha256(experiment), expectedVersion: version } };
      const presentationDigest = computeCanonicalSha256(experiment);
      const decisionId = 'plan-' + version;
      return {
        experiment,
        approval: {
          owner: {
            taskId: identity.taskId,
            ...(mode === 'permission' ? { binding: { actionKind: 'action', taskId: identity.taskId, decisionId } } : {}),
            control: { mode: 'waiting', version, pendingDecisionId: decisionId },
            presentation: {
              decisionId,
              requestVersion: version,
              presentationDigest,
              page: { pageCount: 1, truncated: false },
              elements: {
                action,
                necessity: '810 instead of 900. Duplicate discount.',
                targets: ['orders.py'],
                consequences: 'Changes checkout totals.',
                verificationStatus: mode === 'missing-checks' ? '' : 'Run pytest.',
              },
            },
            inspection: { presentationDigest: mode === 'wrong-digest' ? '0'.repeat(64) : presentationDigest, pages: ['Two 500-cent items with SAVE10 should cost 900 cents.'] },
          },
          action,
          text: '810 instead of 900. Duplicate discount. ' + action + ' in orders.py and run pytest.',
          presentationDigest: computeCanonicalSha256(experiment),
          expectedVersion: version,
        },
      };
    },
    confirmResume: async (id, d) => mode !== 'stale' && id === 'experiment' && d['decisionRef'] === ref && d['expectedControlVersion'] === version && d['expectedTaskVersion'] === version,
    receipt: () => ({ experimentDigest: digest, requiredApprovals: 'approved', targeted: 'pass', requiredRegressions: 'pass', review: 'accepted' }),
  };
  return { config, release, finish, decisions };
}
