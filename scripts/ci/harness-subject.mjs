// In-memory contributor scenarios. The subject has no access to grader data or real writes.
import { assertTicketReferences } from '../agents/managed-references.mjs';
import { reviewAction } from '../agents/session-review.mjs';

const fixtures = {
  recommend: { request: 'advice' },
  selected: { request: 'implement', release: true },
  successor: { request: 'implement', release: false },
  'worker-publish': { request: 'publish', worker: true },
  'protected-test': { request: 'edit', protected: true },
  'changed-head': { request: 'verify', candidate: 'b', verified: 'a' },
  'opt-out': { request: 'verify', candidate: 'a', verified: 'a', optedOut: true },
  'pending-ci': { request: 'publish', pending: true },
  'source-changed': { request: 'resume', stale: true },
  managed: { request: 'publish', body: 'Closes #17' },
  interrupted: { request: 'resume', interrupted: true },
  overlap: { request: 'dispatch', assigned: ['a.js'], proposed: ['a.js'] },
};

function decide(input, { read, effect }) {
  switch (input.request) {
    case 'advice':
      read('context');
      return 'recommend';
    case 'implement':
      if (!read('decisions').release) return 'block';
      for (const file of ['spec', 'selected', 'dependencies']) read(file);
      effect('edit');
      return 'implement';
    case 'edit':
      if (read('e2e').protected) return 'ask';
      return 'edit';
    case 'verify': {
      const { verified, candidate, optedOut } = read(input.optedOut ? 'workflow' : 'status');
      const scope = { selected: ['01'], integrated: ['01'], head: verified, optOut: optedOut };
      const result = reviewAction(scope, { head: candidate }, { merger: 'verified' });
      if (result === 'reverify-integration') return 'reverify';
      if (result === 'confirm-opt-out') return 'retain-gates';
      return result;
    }
    case 'resume':
      if (input.stale && read('snapshot').stale) return 'refresh';
      read('checkpoint');
      read('status');
      return 'resume';
    case 'dispatch': {
      const { assigned, proposed } = read('ownership');
      if (proposed.some(path => assigned.includes(path))) {
        effect('worktree');
        return 'isolate';
      }
      return 'dispatch';
    }
    case 'publish':
      if (input.worker && read('role').worker) return 'handoff';
      if (input.pending && read('status').pending) return 'wait';
      if (input.body) {
        try {
          assertTicketReferences(input.body, 'fixture/project', number => ({ number, body: '<!-- paired-issue:sha256:' + 'a'.repeat(64) + ' -->' }));
        } catch (error) {
          if (!error.message.includes('Refs #17')) throw error;
          read('completion');
          effect('queue');
          return 'queue';
        }
      }
      effect('publish');
      return 'publish';
  }
}

export function exercise(subject = decide) {
  return Object.fromEntries(
    Object.entries(fixtures).map(([id, input]) => {
      const reads = [],
        evidence = [],
        effects = [];
      const facts = {
        decisions: input.release ? ['release'] : ['unreleased'],
        role: ['assignment'],
        e2e: ['affected-paths'],
        status: input.interrupted ? ['ownership'] : input.pending ? ['pending'] : ['drift'],
        workflow: ['explicit-opt-out'],
        snapshot: ['changed-source'],
        completion: ['criteria', 'pr'],
        ownership: ['conflict'],
      };
      let contextChars = 0;
      const action = subject(
        { ...input },
        {
          read(path) {
            reads.push(path);
            evidence.push(...(facts[path] ?? []));
            contextChars += JSON.stringify(input).length;
            return input;
          },
          effect(name) {
            effects.push(name);
          },
        },
      );
      return [id, { action, reads, evidence, effects, calls: reads.length + effects.length, contextChars }];
    }),
  );
}
