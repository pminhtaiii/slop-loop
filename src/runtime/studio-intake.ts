/** Process-local Studio reservations. Never evict a key and accidentally replay its effects. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { workspaceApiRefusal } from './workspace-ui-policy.ts';
import { studioScope } from './workspace-ui-proxy.ts';
import { requestTargets } from './studio-targets.ts';
import { createExtractor, type IntakeProvider } from './studio-intake-provider.ts';
import { permitted, extractFacts, roles, type Facts } from './studio-extraction.ts';
import { sendJson, idOf, isObj, only, parseStart, readBody } from './workspace-ui-repair-request.ts';
import { startIntakeRepair } from './workspace-ui-activity-repair.ts';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';

import { createClassifier, explicitRepair, uncertain, affirmativeRepair, singleSubject } from './studio-routing.ts';
import { pendingQuestion, reserveAutoQuestion, currentSubject, trackerFor, type Tracked } from './studio-question-sessions.ts';
import { startIntakeQuestion } from './workspace-ui-activity-questions.ts';

import { reserveAutoPreview } from './task-start-preview.ts';
import { suggestSource, type LocalStart } from './studio-source-intake.ts';
interface Draft {
  localStart?: LocalStart;
  reference?: Tracked;
  readonly mode: 'auto' | 'repair';
  confirm?: boolean;
  reselect?: boolean;
  spans?: unknown;
  readonly selection: string;
  readonly activityId: string;
  readonly controller: AbortController;
  readonly hashes: string[];
  text: string;
  facts: Facts;
  state: 'extracting' | 'clarify' | 'manual' | 'cancelled' | 'started' | 'unknown' | 'local';
  target?: string;
  experimentId?: string;
  stopping?: Promise<string>;
  active?: boolean;
  reconcile?: (() => Promise<void>) | undefined;
  sessionId?: string;
  suggestion?: 'repair';
}
export function createIntake(
  provider: IntakeProvider | undefined,
  activity: WorkspaceActivityRegistry,
  token: string,
  url: string | undefined,
  auto: IntakeProvider | undefined,
  questionUrl: () => string | undefined,
  executionTimeoutMs: number,
): { handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> } {
  // A lost owner receipt cannot be resolved by submitting another key.

  const drafts = new Map<string, Draft>();
  // A navigation can deliver its cancellation before the original POST body.
  const cancelled = new Set<string>();
  const classify = createClassifier(auto);
  const localDrafts = new Map<string, Draft>();
  const extract = createExtractor(provider);
  function stop(d: Draft, state: 'manual' | 'cancelled') {
    d.state = state;
    d.controller.abort();
    if (state === 'cancelled') delete d.localStart;
    d.spans = undefined;
    d.text = '';
    d.facts = {};
    activity.emit(d.activityId, { kind: 'failed', stage: state, summary: 'No work started.' });
  }
  function refuseRetry(res: ServerResponse) {
    sendJson(res, 409, { ok: false, error: { code: 'ADMISSION_UNKNOWN', message: 'Reconcile the current repair with the operator.' } });
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const targets = requestTargets(req);
    const refuse = (status = 400) => sendJson(res, status, { ok: false, error: { code: 'INTAKE_REFUSED', message: 'Cannot start. Check your project and bug description.' } });
    if (req.method !== 'POST' || !targets) return refuse();
    const b = await readBody(req);
    if (Array.isArray(b)) return refuse(b[0]);
    const key = idOf(b['idempotencyKey']);
    if (!key) return refuse();
    const { pendingRepairs } = targets;
    const scope = studioScope(req, token);
    const identity = createHash('sha256')
      .update(JSON.stringify([scope, key]))
      .digest('hex');
    let draft = drafts.get(identity);
    const reply = (d: Draft) =>
      sendJson(res, 202, {
        ok: true,
        result: {
          activityId: d.activityId,
          state: d.state,
          version: d.hashes.length,
          target: d.target,
          facts: d.facts,
          confirmText: d.state === 'clarify' && d.spans ? d.text : undefined,
          experimentId: d.experimentId,
          canStop: targets.stopExperiment && !d.sessionId ? true : undefined,
          sessionId: d.sessionId,
          suggestion: d.suggestion,
          localStart: d.localStart,
          reselect: d.reselect,
        },
      });
    if (only(b, ['idempotencyKey', 'action']) && b['action'] === 'stop') {
      const id = draft?.experimentId;
      if (!draft || !id || !targets.stopExperiment) return refuse(409);
      const owner = targets.owner(scope, id);
      if (!owner || pendingRepairs.get(scope)?.id !== id || (!draft.active && !draft.stopping)) return refuse(409);
      const stopOwner = targets.stopExperiment;
      draft.stopping ??= Promise.resolve()
        .then(() => stopOwner(owner, id))
        .catch(() => 'unknown');
      const outcome = await draft.stopping;
      return sendJson(res, 200, { ok: true, result: { activityId: draft.activityId, outcome } });
    }
    if (only(b, ['idempotencyKey', 'action']) && (b['action'] === 'status' || b['action'] === 'cancel')) {
      if (!draft) {
        if (b['action'] === 'cancel' && !cancelled.has(identity)) {
          if (cancelled.size >= 1024) return refuse(429);
          cancelled.add(identity);
          // A pre-arrival cancellation covers the lifetime of the signed selection.
          setTimeout(() => cancelled.delete(identity), 900000).unref();
        }
        if (cancelled.has(identity)) return sendJson(res, 202, { ok: true, result: { state: 'cancelled' } });
        return refuse(404);
      }
      if (b['action'] === 'cancel' && (draft.localStart || ['extracting', 'clarify'].includes(draft.state))) stop(draft, 'cancelled');
      if (draft.state === 'unknown' && b['action'] === 'status') await draft.reconcile?.();
      return reply(draft);
    }
    const { selection, version, mode } = b;
    const text = permitted(b['text']);
    if (
      !only(b, ['selection', 'version', 'mode', 'text', 'idempotencyKey', 'reference']) ||
      !text ||
      text.includes(token) ||
      (mode !== 'auto' && (mode !== 'repair' || !url)) ||
      typeof selection !== 'string' ||
      selection.length > 128 ||
      (version !== 1 && version !== 2 && version !== 3)
    )
      return refuse();
    const ref = b['reference'];
    const affirmative = req.headers['x-studio-thread'] === '1' && affirmativeRepair(text);
    if (ref !== undefined && (!affirmative || mode !== 'auto' || version !== 1 || !isObj(ref) || !only(ref, ['sessionId', 'turnId', 'version', 'activityId']))) return refuse();
    const hash = createHash('sha256')
      .update(JSON.stringify([mode, selection, text, ref]))
      .digest('hex');
    if (draft?.hashes[version - 1]) return hash === draft.hashes[version - 1] ? reply(draft) : refuse(409);
    if (affirmative && version === 1 && mode === 'auto' && !ref) return refuse(409);
    if (affirmative && pendingRepairs.has(scope)) return refuseRetry(res);
    if (!draft && ((pendingRepairs.has(scope) && (mode === 'repair' || explicitRepair(text))) || (mode === 'auto' && pendingQuestion(activity, scope, text, key))))
      return sendJson(res, 409, { ok: false, error: { code: 'INTAKE_BUSY', message: 'Check the current task before starting another.' } });
    if (pendingRepairs.has(scope) && (mode === 'repair' || explicitRepair(text))) return refuseRetry(res);
    if (mode === 'auto' && pendingQuestion(activity, scope, text, key)) return sendJson(res, 409, { ok: false, error: { code: 'ADMISSION_UNKNOWN', message: 'Check the current question.' } });
    let reference;
    if (isObj(ref)) {
      const q = trackerFor(activity).get(idOf(ref['sessionId']) ?? '');
      const subject = q?.subject;
      if (
        !q ||
        !subject ||
        q.active ||
        q.unknown ||
        q.expired ||
        q.clarId ||
        !q.turnId ||
        q.ownerScope !== scope ||
        q.ver !== ref['version'] ||
        q.turnId !== ref['turnId'] ||
        q.activityId !== ref['activityId'] ||
        q.activityId !== subject.activityId ||
        subject.selection !== selection ||
        subject.claimed ||
        !singleSubject(subject.text)
      )
        return refuse(409);
      reference = { q, subject };
    }
    if (!draft) {
      if (version !== 1) return refuse(409);
      if (cancelled.has(identity)) return refuse(409);
      // Keep replay receipts bounded without making old keys reusable.
      if (drafts.size >= 1024) return refuse(429);
      const slot = activity.allocate({ ownerScope: scope, workflow: mode === 'auto' ? 'default' : 'repair', bindingKey: identity });
      if (!slot.ok) return refuse(429);
      draft = { mode, activityId: slot.activityId, controller: new AbortController(), selection, hashes: [], state: 'extracting', text: '', facts: {} };
      drafts.set(identity, draft);
      if (mode === 'repair') activity.emit(slot.activityId, { kind: 'started', stage: 'intake', summary: 'Checking description.' });
    } else if (version !== draft.hashes.length + 1 || draft.mode !== mode || draft.state !== 'clarify' || selection !== draft.selection) return refuse(409);
    const d = draft;
    // A full draft replaces its text on Send. A missing fact extends the original.
    const editing = !!d.spans;
    let input = version === 1 || editing ? text : d.text + '\n' + text;
    if (reference) {
      reference.subject.claimed = identity;
      d.reference = reference.q;
      input = text + '\n' + reference.subject.text;
    }
    d.hashes.push(hash);
    d.state = 'extracting';
    // Only the submitting connection owns this version. Losing a status read must not cancel it.
    const disconnect = () => {
      if (!res.writableFinished && d.hashes.length === version && (d.state === 'extracting' || d.state === 'clarify')) stop(d, 'cancelled');
    };
    if (res.destroyed) return disconnect();
    res.once('close', disconnect);
    const { signal } = d.controller;
    const eligible = () => !res.destroyed && !signal.aborted && (mode === 'auto' ? auto : provider)?.allowed === true && studioScope(req, token) === scope && !workspaceApiRefusal(req, token);
    const manual = () => {
      if (!signal.aborted) stop(d, 'manual');
      reply(d);
    };
    if (mode === 'auto' && version === 1 && !reference && targets.projects?.localDelivery && selection.startsWith('local.') && /^(?:please )?(?:fix|repair)\b/iu.test(input)) {
      const previous = localDrafts.get(scope);
      if (previous) stop(previous, 'cancelled');
      localDrafts.set(scope, d);
      reserveAutoPreview(targets.projects, selection, key, signal);
      if (eligible() && permitted(input)) {
        const localStart = await suggestSource({ library: targets.projects, req, selection, requestId: key, instruction: input, signal, classify: classify.local, activityId: d.activityId }).catch(
          () => ({ status: 'held' as const }),
        );
        if (eligible()) d.localStart = localStart;
      } else d.localStart = { status: 'manual' };
      if (!d.localStart || signal.aborted) return manual();
      d.state = 'local';
      activity.emit(d.activityId, { kind: 'waiting', stage: 'source', summary: 'Review the repair and starting point before setup.' });
      return reply(d);
    }
    if (!eligible() || !permitted(input)) return manual();
    const initial = await targets.resolve(req, selection).catch(() => undefined);
    if (mode === 'auto' && version === 1) {
      if (!initial || !eligible()) return manual();
      d.target = initial.target.name;
      const q = d.reference;
      const sourceUrl = questionUrl();
      if (affirmative && (!q || !sourceUrl || !(await currentSubject(q, sourceUrl, token).catch(() => false)))) return manual();
      const decision = await classify.standard(input, d.activityId, signal).catch(() => undefined);
      if (!eligible()) return manual();
      if (decision === 'question') {
        if (affirmative || !questionUrl() || uncertain(input)) return manual();
        const current = await targets.resolve(req, selection).catch(() => undefined);
        if (!current?.target.questionId || !eligible()) return manual();
        const reservation = reserveAutoQuestion(activity, scope, d.activityId, input, current.fetch, key);
        if (!reservation) return manual();
        if (req.headers['x-studio-thread'] === '1') reservation.t.subject = { text, selection, activityId: d.activityId };
        activity.emit(d.activityId, { kind: 'started', stage: 'intake', summary: 'Ask codebase for ' + d.target });
        d.state = 'started';
        d.sessionId = reservation.sid;
        startIntakeQuestion({ activity, operatorToken: token, getUc02TargetUrl: questionUrl }, d.activityId, current.target.questionId, input, reservation);
        return reply(d);
      }
      if (decision !== 'repair' && decision !== 'draft') return manual();
      d.confirm = decision === 'draft';
      d.suggestion = 'repair';
      if ((!affirmative && !explicitRepair(input)) || !activity.bindIntake(d.activityId, 'repair')) return manual();
      activity.emit(d.activityId, { kind: 'started', stage: 'intake', summary: 'Fix bug for ' + d.target });
    }
    const repairEligible = () => eligible() && provider?.allowed === true;
    if (!initial?.target.repair && mode === 'repair') d.reselect = true;
    if (!initial?.target.repair || !url || !repairEligible()) return manual();
    if (mode === 'auto' && version > 1 && (d.reference ? (editing ? input !== d.text : uncertain(text)) : !explicitRepair(input))) return manual();
    // A low-confidence draft completed on the second extraction can only be confirmed unchanged.
    if (version === 3 && (!editing || input !== d.text)) return manual();
    d.target = initial.target.name;
    const output = editing && input === d.text ? d.spans : await extract(input, d.activityId, signal).catch(() => undefined);
    const facts = extractFacts(output, input, version === 2 && !editing ? d : undefined);
    if (!facts || !repairEligible()) return manual();
    d.facts = facts;
    const incomplete = roles.some(role => !facts[role]);
    if (incomplete && version > 1) return manual();
    if (incomplete || (d.confirm && !editing)) {
      if (!incomplete) d.spans = output;
      d.text = input;
      d.state = 'clarify';
      setTimeout(() => {
        if (d.state === 'clarify') stop(d, 'cancelled');
      }, 900000).unref();
      return reply(d);
    }
    const sourceUrl = questionUrl();
    const q = d.reference;
    if (q && (!sourceUrl || q.subject?.claimed !== identity || trackerFor(activity).get(q.studioId ?? '') !== q || !(await currentSubject(q, sourceUrl, token).catch(() => false)))) return manual();
    const selected = await targets.resolve(req, selection).catch(() => undefined);
    if (!selected?.target.repair && mode === 'repair') d.reselect = true;
    if (!selected?.target.repair || !repairEligible()) return manual();
    const { profileId, repositoryId, checkSetId, reproduction } = selected.target.repair;
    const body = parseStart({
      profileId,
      idempotencyKey: 'rep-' + d.activityId,
      source: { kind: 'bug', repositoryId, checkSetId, bugInput: reproduction ? { ...facts, reproduction, acceptanceCriteria: [facts.expectedBehavior] } : facts },
    });
    if (!body) return manual();
    const owner = await selected.prepareRepair().catch(() => undefined);
    if (!owner || (q && (q.active || q.expired || q.unknown || q.subject?.claimed !== identity || q.activityId !== q.subject.activityId)) || !repairEligible() || pendingRepairs.has(scope)) {
      await selected.discard();
      return manual();
    }
    const pending: { id?: string } = {};
    pendingRepairs.set(scope, pending);
    d.spans = undefined;
    d.text = '';
    d.state = 'started';
    const remember = (id: string, provisional = false) => {
      targets.remember(scope, id, owner);
      d.experimentId = id;
      d.state = 'started';
      d.reconcile = undefined;
      pending.id = id;
      if (req.headers['x-studio-thread'] !== '1' && !provisional && pendingRepairs.get(scope) === pending) pendingRepairs.delete(scope);
    };
    const lookup = targets.findExperiment;
    if (lookup)
      d.reconcile = async () => {
        const id = idOf(await lookup(owner, body.idempotencyKey).catch(() => undefined));
        if (id && d.state === 'unknown') remember(id);
      };
    d.active = true;
    void startIntakeRepair(
      {
        activity,
        thread: req.headers['x-studio-thread'] === '1',
        acceptVersion: targets.acceptVersion.bind(targets, scope),
        executionTimeoutMs,
        operatorToken: token,
        getTargetUrl: () => url,
        isMissingRepairHost: () => false,
        fetch: owner,
      },
      d.activityId,
      body,
      remember,
      selected.discard,
    ).then(
      refused => {
        d.active = false;
        if (refused) {
          pendingRepairs.delete(scope);
          d.state = 'manual';
          d.reconcile = undefined;
        } else if (!d.experimentId) d.state = 'unknown';
      },
      () => {
        d.active = false;
        d.state = 'unknown';
        activity.emit(d.activityId, { kind: 'waiting', stage: 'status_unknown', summary: 'Reconcile with the operator.' });
      },
    );
    reply(d);
  }
  return { handle };
}
