// Shared campaign credential policy; callers keep values inside child environments.
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export const campaignEntry = 'dist/tests/runtime/integration/uc03-security-real-run.js';
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function validCredentialFiles(value, absolute = false) {
  return object(value) && Object.entries(value).every(([key, path]) => /^[A-Z_][A-Z0-9_]*$/u.test(key) && typeof path === 'string' && path.length > 0 && (!absolute || isAbsolute(path)));
}

/** Read named credential files, rejecting invalid mappings and empty trimmed values. */
export function loadCredentials(files) {
  if (!validCredentialFiles(files)) throw new Error('invalid-credentials');
  return Object.fromEntries(
    Object.entries(files).map(([key, path]) => {
      const value = readFileSync(path, 'utf8').trim();
      if (!value) throw new Error('empty-credential');
      return [key, value];
    }),
  );
}

export const redact = (value, secrets) => secrets.reduce((output, secret) => output.replaceAll(secret, '[REDACTED]'), value ?? '');
