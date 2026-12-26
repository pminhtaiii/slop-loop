/** Resolve a direct task ref. A loose update can shadow a single older packed row. */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { readRegular } from './project-source.ts';
import { ensure } from './task-state.ts';

export async function directRef(common: string, ref: string): Promise<string | undefined> {
  const packed =
    (await readRegular(common, 'packed-refs', 8 * 1024 * 1024))
      ?.toString()
      .split('\n')
      .filter(line => line.endsWith(' ' + ref)) ?? [];
  ensure(packed.length <= 1);
  const loose = lstatSync(join(common, ref), { throwIfNoEntry: false });
  const id = loose ? (await readRegular(common, ref, 128))?.toString().trim() : packed[0]?.slice(0, -ref.length - 1);
  if (loose || packed.length) ensure(id && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(id));
  return id;
}
