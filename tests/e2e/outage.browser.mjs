import { refusal } from './refusal.mjs';
await refusal(
  f => {
    f.options.deciding = async () => {
      throw Error('controlled outage');
    };
  },
  'Decision unavailable: invalid. Use manual intake.',
  1,
  0,
);
