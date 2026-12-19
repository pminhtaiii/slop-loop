import type { ReadableStreamDefaultReader } from 'node:stream/web';
import type { ActivityEventPayload } from '../../../src/runtime/workspace-ui-activity.ts';

/** Leave the reader open so the fixture controls when the viewer disconnects. */
export async function readCheckStart(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ActivityEventPayload> {
  const decoder = new TextDecoder();
  let pending = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new Error('Studio activity ended before a complete check start');
    const frames = (pending + decoder.decode(value, { stream: true })).split(/\r?\n\r?\n/u);
    pending = frames.pop() ?? '';
    for (const frame of frames) {
      const data = frame
        .split(/\r?\n/u)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5))
        .join('\n');
      if (!data) continue;
      const event = JSON.parse(data) as ActivityEventPayload;
      if (event.stage === 'tool' && event.details?.['operation'] === 'run-check' && event.details['phase'] === 'start') return event;
    }
  }
}
