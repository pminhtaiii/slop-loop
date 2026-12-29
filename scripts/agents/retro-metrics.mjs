// Fold structured root-thread events into counters. Never return call arguments or output.
function object(text) {
  if (typeof text !== 'string') return text;
  if (!text.trimStart().startsWith('{')) return;
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}
const read = /^(?:Get-Content|Select-String|rg|cat|type|git (?:show|diff)|head|tail)\s/i;
const check = /^(?:node (?:--test|scripts\/ci\/|scripts\/agents\/(?:verify|focused-check|factory-state))|(?:pnpm|npm) (?:run )?(?:test|lint|check)|pytest|ruff check)/i;
const poll = /^(?:gh (?:pr checks|run (?:view|list|watch))|node scripts\/agents\/pr-workflow\.mjs status)\b/i;
const recovery = /^(?:node scripts\/agents\/(?:recovery-report|session-history|agent-context\.mjs resume)|git (?:restore|reflog))\b/i;

export const definitions = {
  calls: 'Structured function and custom calls. Nested code invocations may be opaque.',
  commands: 'Direct shell calls with a command argument.',
  failedCommands: 'Shell results with observed nonzero exit.',
  retries: 'Inferred exact command reruns after failure.',
  repeatedReads: 'Inferred duplicate direct read commands within one thread.',
  outputChars: 'Serialized tool result UTF-16 lengths, a volume proxy.',
  truncations: 'Tool results containing explicit truncation markers.',
  compactions: 'Compaction records or context-compacted events, whichever count is higher.',
  tokens: 'Last observed cumulative total tokens. Null without usage.',
  waitMs: 'Sum of timestamped wait call intervals. Overlaps possible.',
  workerLaunches: 'Spawn calls returning a worker ID.',
  workerMs: 'Sum of paired observed worker launch-to-close intervals.',
  ciPolls: 'Recognized direct CI status commands.',
  verifications: 'Recognized direct verification commands.',
  checkPasses: 'Verification commands with observed zero exit.',
  checkFailures: 'Verification commands with observed nonzero exit.',
  repairs: 'Inferred verification reruns after failure and a patch attempt.',
  recoveries: 'Recognized direct recovery commands.',
  followUps: 'User messages or, if unavailable, task starts after the first as a proxy. Intent unknown.',
  missingExits: 'Direct commands without an observed exit.',
  missingLifetimes: 'Worker launches without a measured lifetime.',
  missingWaits: 'Wait calls without a measured interval.',
  missingUsage: 'Sessions without token observations.',
  opaqueCalls: 'Custom exec calls without a direct literal command. Shell activity may be unobservable.',
  unknown: 'Authorization delays, acceptance, intent, defects and causality require independent evidence.',
};

export function metrics() {
  const totals = Object.fromEntries(
    Object.keys(definitions)
      .filter(k => k !== 'unknown')
      .map(k => [k, 0]),
  );
  totals.tokens = null;
  const pending = new Map(),
    failed = new Set(),
    reads = new Set(),
    workers = new Map();
  let userTurns = 0,
    users = 0,
    compacted = 0,
    events = 0,
    repair = false,
    checkFailed = false,
    editing = false;
  function start(p, time) {
    totals.calls++;
    const name = String(p.name).split('.').at(-1);
    const args = object(p.arguments);
    // Only classify a leading, unconditional invocation. Never evaluate saved tool input.
    const nested =
      name === 'exec' && /^(?:\/\/ @exec:[^\n]*\n)?\s*(?:text\(\(?|(?:let|var|const) \w+\s*=\s*)?await tools\.exec_command\(\{\s*cmd\s*:\s*(['"\x60])([^\r\n]*?)\1\s*[,}]/.exec(p.input ?? '');
    if (name === 'exec' && !nested) totals.opaqueCalls++;
    const cmd = nested ? nested[2] : ['exec_command', 'shell_command', 'shell'].includes(name) ? (args?.cmd ?? args?.command) : null;
    const call = { name, time, args };
    if (name === 'apply_patch') {
      editing = true;
      if (checkFailed) repair = true;
    }
    if (['wait', 'wait_agent', 'sleep'].includes(name)) totals.missingWaits++;
    if (typeof cmd === 'string' && cmd.trim()) {
      const command = cmd.trim();
      call.command = command;
      totals.commands++;
      totals.missingExits++;
      if (failed.delete(command)) totals.retries++;
      if (read.test(command)) {
        if (reads.has(command)) totals.repeatedReads++;
        reads.add(command);
      }
      if (poll.test(command)) totals.ciPolls++;
      if (recovery.test(command)) totals.recoveries++;
      if (check.test(command)) {
        call.check = true;
        totals.verifications++;
        if (repair) totals.repairs++;
        repair = false;
      }
    }
    if (p.call_id) pending.set(p.call_id, call);
  }
  function finishCall(p, time) {
    const output = typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? '');
    totals.outputChars += output.length;
    if (/truncated output|output truncated|tokens truncated|lines omitted/i.test(output)) totals.truncations++;
    const call = pending.get(p.call_id);
    if (!call) return;
    pending.delete(p.call_id);
    const result = object(output);
    const worker = result?.agent_id ?? result?.task_name;
    if (call.name === 'spawn_agent' && typeof worker === 'string' && worker) {
      workers.set(worker, time);
      totals.workerLaunches++;
      totals.missingLifetimes++;
    }
    if (call.name === 'close_agent' && !result?.error) {
      const started = workers.get(call.args?.target);
      if (time >= started) {
        totals.workerMs += time - started;
        totals.missingLifetimes--;
        workers.delete(call.args.target);
      }
    }
    if (['wait', 'wait_agent', 'sleep'].includes(call.name) && time >= call.time) {
      totals.waitMs += time - call.time;
      totals.missingWaits--;
    }
    if (!call.command) return;
    const exit = result?.exit_code ?? result?.metadata?.exit_code ?? Number(/^Process exited with code (-?\d+)\s*$/im.exec(output.split(/^Output:/m, 1)[0])?.[1]);
    if (!Number.isSafeInteger(exit)) return;
    totals.missingExits--;
    if (exit !== 0) {
      totals.failedCommands++;
      failed.add(call.command);
    }
    if (call.check) {
      checkFailed = exit !== 0;
      if (checkFailed) totals.checkFailures++;
      else totals.checkPasses++;
    }
  }
  return {
    add(row) {
      const p = row.payload,
        time = Date.parse(row.timestamp);
      if (row.type === 'event_msg' && p.type === 'task_started') userTurns++;
      if (row.type === 'compacted') compacted++;
      if (row.type === 'event_msg') {
        if (p.type === 'user_message') users++;
        if (p.type === 'context_compacted') events++;
        const tokens = p.info?.total_token_usage?.total_tokens;
        if (p.type === 'token_count' && Number.isSafeInteger(tokens) && tokens >= 0) totals.tokens = tokens;
      }
      if (row.type !== 'response_item') return;
      if (['function_call', 'custom_tool_call'].includes(p.type)) start(p, time);
      if (['function_call_output', 'custom_tool_call_output'].includes(p.type)) finishCall(p, time);
    },
    finish() {
      totals.compactions = Math.max(events, compacted);
      totals.followUps = Math.max(0, (users || userTurns) - 1);
      totals.missingUsage = Number(totals.tokens === null);
      const task = editing ? 'editing' : totals.verifications ? 'verification' : totals.ciPolls ? 'monitoring' : reads.size ? 'inspection' : 'other';
      return { task, totals };
    },
  };
}
