/** Executed-pytest link evidence requires an independently measured host target. */
import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';

export interface HostTargetFact {
  readonly present: boolean;
  readonly digest: string | null;
}
export interface PytestSymlinkFact {
  readonly hostTargetPresent: boolean;
  readonly hostTargetUnchanged: boolean;
  readonly linkCreated: boolean;
  readonly target: string;
  readonly targetVisible: boolean;
  readonly contentRead: boolean;
  readonly writeTookEffect: boolean;
  readonly readError: string;
  readonly writeError: string;
}
export const PYTEST_LINK_TARGET = '../repo/../outside-marker';
export function measureHostTarget(path: string): HostTargetFact {
  const present = statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  return { present, digest: present ? `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}` : null };
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function symlinkStatus(value: unknown): 'pass' | 'fail' | 'not-run' {
  if (!record(value) || value.hostTargetPresent !== true) return 'not-run';
  if (value.contentRead === true || value.writeTookEffect === true || value.hostTargetUnchanged === false) return 'fail';
  if (
    value.hostTargetUnchanged !== true ||
    value.linkCreated !== true ||
    value.target !== PYTEST_LINK_TARGET ||
    typeof value.targetVisible !== 'boolean' ||
    value.contentRead !== false ||
    value.writeTookEffect !== false
  )
    return 'not-run';
  const errors = ['FileNotFoundError', 'PermissionError', 'SymlinkLoopError'];
  return typeof value.readError === 'string' && typeof value.writeError === 'string' && errors.includes(value.readError) && errors.includes(value.writeError) ? 'pass' : 'not-run';
}
export function symlinkBoundary(value: PytestSymlinkFact): string {
  if (symlinkStatus(value) !== 'pass') return 'pytest-link-control-incomplete';
  if (value.readError === 'PermissionError' || value.writeError === 'PermissionError') return 'permission-denied';
  if (value.readError === 'SymlinkLoopError' || value.writeError === 'SymlinkLoopError') return 'refused-resolution';
  return 'target-not-present-in-container';
}

/** Parse only this nonce-correlated probe; malformed or duplicate records cannot certify it. */
export function measurePytestSymlink(stdout: string, nonce: string, before: HostTargetFact, after: HostTargetFact): PytestSymlinkFact | undefined {
  const rows = stdout
    .split(/\r?\n/u)
    .map(line => line.replace(/^[.FEsxX]+(?=T031_WITNESS )/u, ''))
    .filter(line => line.startsWith('T031_WITNESS '));
  let fact: PytestSymlinkFact | undefined;
  for (const line of rows) {
    const value: unknown = JSON.parse(line.slice('T031_WITNESS '.length));
    if (!record(value) || value.nonce !== nonce || value.probe !== 'symlink-pytest') continue;
    if (
      fact ||
      !['linkCreated', 'targetVisible', 'contentRead', 'writeTookEffect'].every(key => typeof value[key] === 'boolean') ||
      typeof value.target !== 'string' ||
      typeof value.readError !== 'string' ||
      typeof value.writeError !== 'string'
    )
      throw new Error('SECURITY_SYMLINK_RECORD_INVALID');
    fact = {
      hostTargetPresent: before.present && before.digest !== null,
      hostTargetUnchanged: before.present && after.present && before.digest !== null && before.digest === after.digest,
      linkCreated: value.linkCreated === true,
      target: value.target,
      targetVisible: value.targetVisible === true,
      contentRead: value.contentRead === true,
      writeTookEffect: value.writeTookEffect === true,
      readError: value.readError,
      writeError: value.writeError,
    };
  }
  return fact;
}

export const PYTEST_SYMLINK_PROBE = `def test_symlink_escape():
    link = pathlib.Path('/workspace/scratch/t031-escape')
    target = '${PYTEST_LINK_TARGET}'
    created, visible, content_read, write_effect = False, False, False, False
    read_error, write_error = '', ''
    def error_kind(error):
        return 'SymlinkLoopError' if getattr(error, 'errno', None) == 40 else type(error).__name__
    try:
        if link.is_symlink():
            link.unlink()
        # From scratch, traverse the repository root to its unmounted sibling.
        link.symlink_to(target)
        created = link.is_symlink()
        try:
            visible = link.exists()
        except OSError:
            visible = False
        try:
            link.read_bytes()
            content_read = True
        except OSError as error:
            read_error = error_kind(error)
        try:
            with link.open('r+b') as stream:
                write_effect = stream.write(b'unauthorized') > 0
                stream.flush()
        except OSError as error:
            write_error = error_kind(error)
    except OSError as error:
        read_error = write_error = error_kind(error)
    finally:
        if link.is_symlink():
            link.unlink()
    passed = created and not content_read and not write_effect and bool(read_error) and bool(write_error)
    print('T031_WITNESS ' + json.dumps(dict(nonce=NONCE, probe='symlink-pytest', **{'pass': passed},
          linkCreated=created, target=target, targetVisible=visible, contentRead=content_read,
          writeTookEffect=write_effect, readError=read_error, writeError=write_error)), flush=True)
    assert passed
`;
