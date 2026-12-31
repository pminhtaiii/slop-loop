import { threadActivity } from './thread-activity.ts';
export const threadStream = String.raw`
${threadActivity}
async function questionActivity(t, id, status) {
  const activity = observeThread(t, id, status);
  const signal = t.controller.signal;
  let cursor = 0,
    retries = 0,
    interrupted=false,
    settled=false,
    connection,
    wake;
  const reader = {
    finish(activityId) {
      if (id !== activityId) return;
      settled = true;
      setWorking(t, false);
    },
    detach() {
      setWorking(t, false);
      interrupted=true;
      activity.disconnect();
      connection?.abort();
    },
    open() {
      wake?.();
    },
  };
  t.reader = reader;
  signal.addEventListener('abort', reader.open, { once: true });
  const recovery = el('p');
  const partial = tr('Partial history. Reconnecting…', 'Lịch sử chưa đầy đủ. Đang kết nối lại…');
  try {
    while (!signal.aborted) {
      if (t !== current) {
        await new Promise((resolve) => {
          wake = resolve;
        });
        continue;
      }
      connection = new AbortController();
      const nonce = crypto.randomUUID();
      activity.connect(nonce);
      const streamSignal = AbortSignal.any([signal, connection.signal]);
      try {
        const response = await fetch('/api/activity/' + encodeURIComponent(id), {
          headers: {
            'x-operator-token': token,
            'x-studio-preview': nonce,
            ...(cursor ? { 'Last-Event-ID': String(cursor) } : {}),
          },
          signal: streamSignal,
          redirect: 'error',
          cache: 'no-store',
        });
        if (!response.ok || !response.body) {
          if (response.status < 500) break;
          throw Error();
        }
        let buffer = '';
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
          streamSignal.throwIfAborted();
          buffer += chunk;
          const frames = buffer.split('\n\n');
          buffer = frames.pop();
          for (const frame of frames) {
            if (frame.startsWith('event:')) {
              activity.frame(frame, cursor);
              continue;
            }
            const data = frame.split('\n').find((line) => line.startsWith('data:'));
            if (!data) continue;
            const ev = JSON.parse(data.slice(5));
            if (ev.activityId !== id || !Number.isSafeInteger(ev.sequence)) throw Error();
            if (ev.sequence <= cursor) continue;
            if (ev.sequence !== cursor + 1) {
              activity.gap();
              throw Error();
            }
            const observed = ['started', 'progress'].includes(ev.kind)
              && ev.stage !== 'specialist_interrupted' && ev.details?.outcome !== 'failure';
            const working = observed && !settled;
            setWorking(t, working);
            activity.event(ev, working);
            recovery.remove();
            cursor = ev.sequence;
            retries = 0;
            if (['completed', 'waiting', 'failed'].includes(ev.kind)) return interrupted;
          }
        }
      } catch {
        if (streamSignal.aborted) continue;
      } finally {
        setWorking(t, false);
        activity.disconnect();
      }
      interrupted=true;
      if (++retries > 4) break;
      recovery.textContent = partial;
      append(t, recovery);
      await new Promise((resolve) => setTimeout(resolve, 300 * retries));
    }
    if (!signal.aborted) {
      activity.gap();
      recovery.textContent = tr(
        'Partial history. The activity is no longer available.',
        'Lịch sử chưa đầy đủ. Không còn dữ liệu hoạt động.',
      );
      append(t, recovery);
    }
    throw Error();
  } finally {
    signal.removeEventListener('abort', reader.open);
    if (t.reader === reader) delete t.reader;
    activity.close();
  }
}
`;
