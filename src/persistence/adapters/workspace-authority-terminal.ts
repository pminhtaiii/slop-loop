/** Selected-store terminal observation and acknowledgement; never issues authority. */
import {
  refuse,
  opFile,
  validOperation,
  resources,
  same,
  type Context,
  type Head,
  type Binding,
  type Result,
  type View,
  type Pending,
  type WorkspaceTerminalFacts,
  type Operation,
} from './workspace-authority-records.ts';
const HEAD = 'workspace-authority.json';
/** Already-locked canonical terminal acknowledgement; returns detached facts, never authority. */
export async function replayCommittedTerminal(
  ctx: Context,
  head: Head,
  binding: Binding,
  operationId: string,
): Promise<Result<Readonly<{ view: View; operation: Pending; terminal: WorkspaceTerminalFacts }>, 'replayed'>> {
  if (ctx.tail.kind === 'transition') refuse('tail-unresolved');
  if (head.pending && head.pending.operationId !== operationId) refuse('pending');
  const record = (await ctx.read<Operation>(opFile(operationId), validOperation)) ?? refuse('absent');
  const { operation, terminal } = record.content;
  if (operation.operationId !== operationId) refuse('conflict');
  if (operation.generation !== head.generation) refuse('stale');
  if (!resources(Object.values(binding.resources))(operation.resources)) refuse('foreign');
  if (head.pending && (ctx.tail.kind !== 'operation-terminal' || !same(ctx.tail.record, record) || !same(head.pending, operation))) refuse('conflict');
  const resolved = head.pending ? (await ctx.put(HEAD, { ...head, pending: null, revision: head.revision + 1 })).content : head;
  const view: View = structuredClone({ ...resolved, tail: 'none' });
  return { status: 'replayed' as const, view, ...structuredClone({ operation, terminal }) };
}

/** Already-locked observation; no head acknowledgement or effects. */
export async function observeCommittedTerminal(ctx: Context, head: Head, operationId: string): Promise<Result<Readonly<{ operation: Pending; terminal: WorkspaceTerminalFacts }>, 'observed'>> {
  const record = await ctx.read<Operation>(opFile(operationId), validOperation);
  if (!record || record.content.operation.generation !== head.generation) return refuse('absent');
  if (head.pending && !same(head.pending, record.content.operation)) refuse('conflict');
  return { status: 'observed', ...structuredClone(record.content) };
}
