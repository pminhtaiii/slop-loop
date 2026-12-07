// Durable local campaign supervision. Rules are exact data matches; answers are
// recorded as relay decisions, never as proof of human approval or owner acceptance.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { atomicWrite } from './agent-store.mjs';
import { campaignEntry, object, validCredentialFiles, loadCredentials, redact as redactSecrets } from './campaign-shared.mjs';

const fields = ['action', 'necessity', 'targets', 'consequences', 'verification'];
const approvalPrompt = 'Type "approve" or "reject" (anything else aborts with no decision):';
const feedbackPrompt = 'Type "revise" or "terminate" (anything else leaves the task paused):';
const text = value => typeof value === 'string' && value.length > 0;
const choice = value => ['approve', 'reject', 'revise', 'terminate'].includes(value);

async function writeStatus(path, content) {
  // Windows readers can briefly deny replacement. Keep the old complete file
  // visible while the shared atomic writer retries replacement.
  for (let attempt = 0; ; attempt++) {
    try {
      await atomicWrite(path, content);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt === 100) {
        throw new Error('atomic-write-failed', { cause: error });
      }
      await delay(10);
    }
  }
}

function configuration(file) {
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (!object(config) || !['checkout', 'evidence', 'relayDir', 'rulesFile'].every(key => text(config[key]))) throw new Error('invalid-config');
  for (const key of ['heartbeatMs', 'pollMs']) {
    if (config[key] !== undefined && (!Number.isInteger(config[key]) || config[key] < 25 || config[key] > (key === 'heartbeatMs' ? 30000 : 1000))) throw new Error('invalid-interval');
  }
  if (config.entry !== undefined && !text(config.entry)) throw new Error('invalid-entry');
  if (config.credentialFiles !== undefined && !validCredentialFiles(config.credentialFiles)) throw new Error('invalid-credentials');
  const rules = JSON.parse(readFileSync(config.rulesFile, 'utf8'));
  const ids = new Set();
  if (!Array.isArray(rules)) throw new Error('invalid-rules');
  for (const rule of rules) {
    if (
      !object(rule) ||
      !['id', 'caseId', 'reason'].every(key => text(rule[key])) ||
      !object(rule.userApproval) ||
      !['by', 'at', 'quote'].every(key => text(rule.userApproval[key]) && rule.userApproval[key].trim().length > 0) ||
      !['approve', 'reject'].includes(rule.answer) ||
      !object(rule.prompt) ||
      Object.keys(rule.prompt).length !== fields.length ||
      !fields.every(key => text(rule.prompt[key])) ||
      ids.has(rule.id)
    )
      throw new Error('invalid-rule');
    ids.add(rule.id);
  }
  return { config, rules };
}

async function run(config, rules) {
  const statusFile = join(config.relayDir, 'status.json');
  const logFile = join(config.relayDir, 'campaign.log');
  const answerFile = join(config.relayDir, 'answer.json');
  let credentials;
  let secrets = [];
  const redact = value => redactSecrets(value, secrets);
  const sanitize = value => {
    if (typeof value === 'string') return redact(value);
    if (Array.isArray(value)) return value.map(sanitize);
    if (object(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), sanitize(item)]));
    return value;
  };
  const status = {
    schema: 'campaign-relay/1',
    pid: process.pid,
    childPid: null,
    state: 'starting',
    heartbeat: null,
    currentCase: null,
    pendingPrompt: null,
    answers: [],
    exitCode: null,
    signal: null,
  };
  let writes = Promise.resolve();
  let pendingWrites = 0;
  let writeFailed = false;
  let child;
  const save = () => {
    if (writeFailed) return writes;
    status.heartbeat = new Date().toISOString();
    const content = `${JSON.stringify(sanitize(status), null, 2)}\n`;
    pendingWrites++;
    // Serialize immutable snapshots so asynchronous replacements cannot regress status.
    writes = writes
      .then(() => {
        if (!writeFailed) return writeStatus(statusFile, content);
      })
      .catch(() => {
        writeFailed = true;
        child?.kill();
        process.stderr.write('campaign-relay: status-write-failed\n');
        process.exitCode = 2;
      })
      .finally(() => {
        pendingWrites--;
      });
    return writes;
  };
  const log = value => appendFileSync(logFile, redact(value), { mode: 0o600 });
  await save();
  if (writeFailed) return;
  try {
    credentials = loadCredentials(config.credentialFiles ?? {});
    secrets = Object.values(credentials);
  } catch {
    status.state = 'finished';
    status.exitCode = 2;
    status.error = 'credential-load-failed';
    save();
    process.exitCode = 2;
    return;
  }
  child = spawn(process.execPath, [config.entry ?? campaignEntry, '--campaign', '--evidence', config.evidence], {
    cwd: config.checkout,
    env: { ...process.env, ...credentials },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let frame = null;
  let frameLines = [];
  let finished = false;
  const answer = async (pending, value, rule = null) => {
    const record = {
      promptId: pending.promptId,
      decisionId: pending.decisionId,
      caseId: pending.caseId,
      answer: value,
      actor: rule ? 'rule' : 'human',
      source: rule ? 'rule' : 'separate-command',
      rule,
      ruleId: rule?.id ?? null,
      userApproval: rule?.userApproval ?? null,
      time: new Date().toISOString(),
    };
    status.answers.push(record);
    status.pendingPrompt = null;
    status.state = 'running';
    log(`\n[relay] agent-decision ${JSON.stringify(record)}\n`);
    await save();
    if (!writeFailed) child.stdin.write(`${value}\n`);
  };
  const onLine = line => {
    const header = /^CASE ([^:\s]+): (approval|feedback) required for task (.+)\.$/u.exec(line);
    if (header) {
      status.currentCase = header[1];
      frame = { caseId: header[1], kind: header[2], fields: {}, decisionId: null, requestVersion: null, presentationDigest: null };
      frameLines = [line];
    } else if (frame) {
      frameLines.push(line);
      const field = /^ {2}(action|necessity|targets|consequences|verification): (.*)$/u.exec(line);
      if (field) frame.fields[field[1]] = field[2];
      const decision = /^ {2}decision: (\S+) v(\d+) (\S+)$/u.exec(line);
      if (decision) [frame.decisionId, frame.requestVersion, frame.presentationDigest] = [decision[1], Number(decision[2]), decision[3]];
    }
    if (line === approvalPrompt || line === feedbackPrompt) {
      const pending = { ...frame, promptId: randomUUID(), text: frame ? frameLines.join('\n') : line };
      status.pendingPrompt = pending;
      status.state = 'waiting';
      save();
      const matches = rules.filter(rule => {
        if (frame?.kind !== 'approval' || !frame.decisionId || rule.caseId !== frame.caseId) return false;
        const expected = [frameLines[0], ...fields.map(key => `  ${key}: ${rule.prompt[key]}`), `  decision: ${frame.decisionId} v${frame.requestVersion} ${frame.presentationDigest}`, approvalPrompt];
        return JSON.stringify(expected) === JSON.stringify(frameLines);
      });
      if (matches.length === 1) answer(pending, matches[0].answer, matches[0]);
    } else save();
  };
  // Retain incomplete secret prefixes across chunks before writing or parsing anything.
  const streams = [child.stdout, child.stderr].map((stream, index) => {
    let buffer = '';
    let lines = '';
    const emit = output => {
      log(output);
      if (index !== 0) {
        save();
        return;
      }
      lines += output;
      let newline;
      while ((newline = lines.indexOf('\n')) !== -1) {
        const line = lines.slice(0, newline).replace(/\r$/u, '');
        lines = lines.slice(newline + 1);
        onLine(line);
      }
      save();
    };
    const flush = (final = false) => {
      buffer = redact(buffer);
      let keep = 0;
      if (!final) for (const secret of secrets) for (let n = 1; n < secret.length; n++) if (buffer.endsWith(secret.slice(0, n))) keep = Math.max(keep, n);
      const output = buffer.slice(0, buffer.length - keep);
      buffer = keep ? buffer.slice(-keep) : '';
      if (output) emit(output);
      if (final && lines) {
        onLine(lines);
        lines = '';
      }
    };
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      buffer += chunk;
      flush();
    });
    return () => flush(true);
  });
  child.on('spawn', () => {
    status.childPid = child.pid;
    status.state = 'running';
    save();
  });
  child.on('error', () => {
    status.error = 'child-start-failed';
    save();
  });
  child.stdin.on('error', () => {
    status.error = 'child-input-failed';
    save();
  });
  // Pending event writes already carry a heartbeat; do not queue timer-only snapshots behind them.
  const heartbeat = setInterval(() => {
    if (pendingWrites === 0) save();
  }, config.heartbeatMs ?? 10000);
  const poll = setInterval(() => {
    if (!status.pendingPrompt || !existsSync(answerFile)) return;
    let submitted;
    try {
      submitted = JSON.parse(readFileSync(answerFile, 'utf8'));
    } catch {
      renameSync(answerFile, `${answerFile}.invalid-${Date.now()}`);
      status.lastAnswerError = 'unreadable-answer';
      save();
      return;
    }
    unlinkSync(answerFile);
    const pending = status.pendingPrompt;
    const allowed = pending.kind === 'feedback' ? ['revise', 'terminate'] : ['approve', 'reject'];
    if (!object(submitted) || submitted.promptId !== pending.promptId || !allowed.includes(submitted.answer)) {
      status.lastAnswerError = 'stale-or-invalid-answer';
      save();
      return;
    }
    answer(pending, submitted.answer);
  }, config.pollMs ?? 250);
  child.on('close', (code, signal) => {
    finished = true;
    clearInterval(heartbeat);
    clearInterval(poll);
    streams.forEach(flush => flush());
    status.state = 'finished';
    status.exitCode = code;
    status.signal = signal;
    log(`\n[relay] campaign-exit ${JSON.stringify({ code, signal })}\n`);
    save();
  });
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.on(signal, () => {
      if (!finished) child.kill();
    });
}

async function main(args) {
  const [command, file, promptId, value] = args;
  if (command === 'answer' && args.length === 4 && text(promptId) && choice(value)) {
    const status = JSON.parse(readFileSync(file, 'utf8'));
    if (status.state !== 'waiting' || status.pendingPrompt?.promptId !== promptId) throw new Error('no-matching-prompt');
    const answerFile = join(resolve(file, '..'), 'answer.json');
    // Exclusive creation prevents competing sessions from replacing an accepted answer.
    writeFileSync(answerFile, JSON.stringify({ promptId, answer: value }), { flag: 'wx', mode: 0o600 });
    return;
  }
  if (!['start', 'run'].includes(command) || args.length !== 2) throw new Error('usage');
  const { config, rules } = configuration(file);
  if (command === 'run') return run(config, rules);
  mkdirSync(config.relayDir, { mode: 0o700 });
  const env = { ...process.env };
  for (const key of Object.keys(config.credentialFiles ?? {})) delete env[key];
  const relay = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run', resolve(file)], { detached: true, stdio: 'ignore', windowsHide: true, env });
  relay.on('error', () => {
    process.stderr.write('campaign-relay: launch failed\n');
    process.exitCode = 2;
  });
  relay.unref();
  process.stdout.write(`${JSON.stringify({ pid: relay.pid, statusFile: join(config.relayDir, 'status.json') })}\n`);
}

main(process.argv.slice(2)).catch(() => {
  // Never print exception messages: JSON, filesystem and spawn errors can contain secrets.
  process.stderr.write('campaign-relay: refused; check configuration, rules and pending prompt\n');
  process.exitCode = 2;
});
