import { refusal } from './refusal.mjs';
await refusal(
  f => {
    f.options.missing = true;
  },
  'Unsupported answer or insufficient evidence.',
  1,
  1,
);
