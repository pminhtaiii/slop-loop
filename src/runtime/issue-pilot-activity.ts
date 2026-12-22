import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { isObj } from './workspace-ui-repair-request.ts';
/** Publish a bounded triage summary. Raw report, model and approval data stay outside the event stream. */
export function issueActivity(registry: WorkspaceActivityRegistry): { owns: (id: string) => boolean; record: (scope: string, result: unknown) => unknown } {
  const streams = new Map<string, string>();
  return {
    owns: (id: string) => [...streams.values()].includes(id),
    record(scope: string, result: unknown) {
      if (!isObj(result) || typeof result['activityId'] !== 'string') return result;
      const id = result['activityId'];
      const prior = streams.get(id);
      if (prior) return { ...result, streamId: prior };
      const slot = registry.allocate({ workflow: 'triage', bindingKey: id, ownerScope: scope });
      if (!slot.ok) return result;
      if (streams.size >= 128) streams.delete(streams.keys().next().value ?? '');
      streams.set(id, slot.activityId);
      const value = result['outcome'];
      const code = typeof value === 'string' && ['answered', 'repair-offer', 'partial', 'unsupported', 'withdrawn'].includes(value) ? value : 'unconfirmed';
      registry.emit(slot.activityId, { kind: code === 'unconfirmed' ? 'failed' : 'completed', stage: 'issue-triage', summary: 'Issue triage result: ' + code, outcomeCode: code });
      return { ...result, streamId: slot.activityId };
    },
  };
}
