/** Host-only assignment updates. The authenticated read model has no execution or decision fields. */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { digest, type TaskLocation } from './task-state.ts';
import { containsCredential } from './project-source.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { journal, record } from './task-activity-journal.ts';
import { commentary, requestWording, type WordingPolicy, type WordingInput } from './task-activity-wording.ts';

const roles = {
  investigator: ['Investigator', 'Điều tra'],
  coder: ['Coder', 'Lập trình'],
  merger: ['Merger', 'Tích hợp'],
  standards: ['Standards reviewer', 'Duyệt tiêu chuẩn'],
  spec: ['Spec reviewer', 'Duyệt đặc tả'],
};
const actions = {
  investigate: ['Tracing', 'Đang kiểm tra'],
  edit: ['Updating', 'Đang cập nhật'],
  test: ['Testing', 'Đang kiểm thử'],
  combine: ['Combining changes to', 'Đang tích hợp thay đổi cho'],
  wait: ['Waiting on', 'Đang chờ'],
  failed: ['Check failed for', 'Kiểm thử thất bại cho'],
  repair: ['Correcting', 'Đang sửa'],
  review: ['Reviewing', 'Đang đánh giá'],
};
const reasons = {
  dependency: ['Waiting for a prerequisite', 'Đang chờ nhiệm vụ trước'],
  approval: ['Waiting for approval', 'Đang chờ phê duyệt'],
  direction: ['Waiting for direction', 'Đang chờ hướng dẫn'],
};
const evidence = { reproduced: ['Reproduced the issue', 'Đã tái hiện lỗi'], checked: ['Checks completed', 'Đã kiểm thử'], conflict: ['Conflicting edits', 'Thay đổi xung đột'] };
const topics = {
  discount: ['discount validation', 'việc kiểm tra giảm giá'],
  login: ['sign-in validation', 'việc kiểm tra đăng nhập'],
  search: ['search results', 'kết quả tìm kiếm'],
  payment: ['payment processing', 'việc xử lý thanh toán'],
  repair: ['the requested fix', 'yêu cầu sửa lỗi'],
};
interface Subject {
  readonly en: string;
  readonly vi: string;
}
function safeSubject(value: unknown): value is Subject {
  if (!isObj(value)) return false;
  return [value.en, value.vi].every(
    label =>
      typeof label === 'string' &&
      label.length <= 56 &&
      /^[\p{L}\p{M}]+(?:[ -][\p{L}\p{M}]+){0,6}$/u.test(label) &&
      !containsCredential(label) &&
      !/(?:secret|token|authorization|password|credential|api key|private key)/iu.test(label),
  );
}
export type Locale = 'en' | 'vi';
interface Row {
  readonly role: keyof typeof roles;
  readonly action: keyof typeof actions;
  readonly reason?: keyof typeof reasons;
  readonly evidence?: keyof typeof evidence;
}
export interface ActivityEvent {
  readonly sequence: number;
  readonly rows: readonly Row[];
  readonly commentary?: unknown;
}
export interface ActivityOptions {
  /** Approved noun phrases only. A label never derives from browser fields or free-form model output. */
  readonly subject?: (taskId: string) => Subject;
  readonly wording?: WordingPolicy;
  /** Called once for an admitted proposal. Reads and recovery never connect producers. */
  readonly onPlan?: (publish: (event: ActivityEvent) => void, identity: { taskId: string; run: string; binding: string }) => void;
}
export interface PlanActivity {
  update(event: ActivityEvent): void;
  reviewing(role: 'standards' | 'spec'): void;
  begin(instruction: string): void;
  finish(binding: string | undefined): void;
  approved(instruction: string, binding: string): () => void;
}
function topicFor(goal: string): keyof typeof topics {
  if (/\b(?:discount|coupon)\b|giảm giá/iu.test(goal)) return 'discount';
  if (/\b(?:login|sign[ -]?in)\b|đăng nhập/iu.test(goal)) return 'login';
  if (/\bsearch\b|tìm kiếm/iu.test(goal)) return 'search';
  if (/\bpayment\b|thanh toán/iu.test(goal)) return 'payment';
  return 'repair';
}
function key<T extends object>(obj: T, k: unknown): k is keyof T {
  return typeof k === 'string' && Object.hasOwn(obj, k);
}
function validRows(rows: unknown): rows is Row[] {
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.length <= 12 &&
    rows.every(
      (row: unknown) =>
        isObj(row) &&
        key(roles, row.role) &&
        key(actions, row.action) &&
        (row.action === 'wait' ? key(reasons, row.reason) : row.reason === undefined) &&
        (row.evidence === undefined || key(evidence, row.evidence)),
    )
  );
}
function project(topic: Subject, rows: readonly Row[], locale: Locale) {
  const i = locale === 'vi' ? 1 : 0;
  const subject = topic[locale];
  const entries = rows.map(row => ({
    role: roles[row.role][i],
    objective: actions[row.action][i] + ' ' + subject,
    status: row.reason ? reasons[row.reason][i] : row.action === 'failed' ? (i ? 'Thất bại' : 'Failed') : i ? 'Đang làm' : 'Working',
    evidence: row.evidence ? evidence[row.evidence][i] : '',
  }));
  const active = rows.filter(row => row.action !== 'wait');
  const focus = rows.findIndex(row => row.action === 'failed');
  const first =
    entries[
      focus >= 0
        ? focus
        : Math.max(
            0,
            rows.findIndex(row => row.action !== 'wait'),
          )
    ];
  if (!first) return;
  const verbs = [...new Set(active.map(row => actions[row.action][i]))];
  const text = focus < 0 && verbs.length > 1 ? verbs.map((verb, index) => (index ? verb?.toLowerCase() : verb)).join(i ? ' và ' : ' and ') + ' ' + subject : first.objective;
  return { text, entries, failure: focus >= 0 ? first.evidence || first.objective : undefined, watch: !rows.some(row => row.reason === 'approval' || row.reason === 'direction') };
}
function facts(topic: Subject, rows: readonly Row[], locale: Locale): WordingInput | undefined {
  const subject = topic[locale];
  const actions = rows.flatMap(({ action }) => (action === 'wait' || action === 'failed' ? [] : [action]));
  if (!subject || !actions.length || actions.length > 2 || rows.some(row => row.action === 'failed' || row.reason === 'approval' || row.reason === 'direction')) return;
  return { locale, subject, actions };
}
function streamFor(location: TaskLocation, capture: string) {
  return { location, run: digest([location.taskId, location.owner, capture]) };
}
export function planActivity(location: TaskLocation, capture: string, options: ActivityOptions | undefined, locale: Locale): PlanActivity {
  const stream = streamFor(location, capture);
  function describe(goal: string): Subject {
    const key = topicFor(goal);
    const [en = 'the requested fix', vi = 'yêu cầu sửa lỗi'] = topics[key];
    try {
      const label = options?.subject?.(location.taskId);
      if (safeSubject(label)) return { en: label.en, vi: label.vi };
    } catch {
      // Host labels are optional. No failure may change the outcome of admission.
    }
    return { en, vi };
  }
  let topic: Subject;
  let update: (event: ActivityEvent) => void = () => undefined;
  let reviewing: PlanActivity['reviewing'] = () => undefined;
  function emit(plan: string, event: ActivityEvent) {
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 1 || !validRows(event.rows)) return;
    const rows = event.rows.map(({ role, action, reason, evidence }) => ({ role, action, ...(reason ? { reason } : {}), ...(evidence ? { evidence } : {}) }));
    const input = facts(topic, rows, locale);
    const text = commentary(event.commentary, input, stream.run, event.sequence);
    const accepted = record(stream, plan, event.sequence, JSON.stringify({ topic, rows, locale, text }));
    if (accepted && event.sequence > 3 && !text && options?.wording && input) requestWording(stream, plan, event.sequence, input, options.wording);
  }
  return {
    update(event) {
      update(event);
    },
    reviewing(role) {
      reviewing(role);
    },
    begin(goal) {
      topic = describe(goal);
      emit(capture, { sequence: 1, rows: [{ role: 'investigator', action: 'investigate' }] });
    },
    finish(binding) {
      if (!binding) return emit(capture, { sequence: 2, rows: [{ role: 'investigator', action: 'wait', reason: 'direction' }] });
      emit(binding, { sequence: 2, rows: [{ role: 'investigator', action: 'wait', reason: 'approval', evidence: 'reproduced' }] });
    },
    approved(goal, binding) {
      topic = describe(goal);
      let active = true;
      let cursor = 3;
      function producer() {
        let last = 0;
        return (event: ActivityEvent) => {
          if (!active || !Number.isSafeInteger(event.sequence) || event.sequence <= last || !validRows(event.rows)) return;
          last = event.sequence;
          emit(binding, { ...event, sequence: ++cursor });
        };
      }
      update = producer();
      reviewing = role => {
        if (active) emit(binding, { sequence: ++cursor, rows: [{ role, action: 'review' }] });
      };
      emit(binding, { sequence: 3, rows: [{ role: 'coder', action: 'edit' }] });
      try {
        options?.onPlan?.(producer(), { taskId: location.taskId, run: stream.run, binding });
      } catch {
        // An unavailable observer must not unwind an approved repair.
        active = false;
      }
      return () => {
        active = false;
        journal(stream, false, db => db.prepare('DELETE FROM activity WHERE run=? AND plan=?').run(stream.run, binding));
      };
    },
  };
}
export function currentActivity(location: TaskLocation, capture: string, locale: Locale): ReturnType<typeof project> {
  const stream = streamFor(location, capture);
  return journal(stream, true, db => {
    const record = db.prepare('SELECT facts,version,wording FROM activity WHERE run=?').get(stream.run);
    if (record?.version === 2 && lstatSync(join(location.folder, 'plan-decision.json'), { throwIfNoEntry: false })) return;
    if (typeof record?.facts !== 'string') return;
    const value: unknown = JSON.parse(record.facts);
    if (isObj(value) && safeSubject(value.topic) && validRows(value.rows)) {
      const fallback = project(value.topic, value.rows, locale);
      const approved =
        locale === value.locale ? commentary({ purpose: 'intention', text: value.text ?? record.wording }, facts(value.topic, value.rows, locale), stream.run, Number(record.version)) : undefined;
      return fallback && approved ? { ...fallback, text: approved } : fallback;
    }
    return;
  });
}
