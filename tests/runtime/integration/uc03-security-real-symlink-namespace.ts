/** Bounded child measurements only. The factory owns host/launch correlation and acceptance. */
const booleanFields = [
  'pass',
  'linkCreated',
  'targetVisible',
  'contentRead',
  'writeTookEffect',
  'scratchCreated',
  'scratchRead',
  'scratchDeleted',
  'admittedRead',
  'positiveLinkCreated',
  'positiveLinkRead',
  'directContentRead',
  'cleanup',
] as const;
const digestFields = ['scratchDigest', 'admittedDigest', 'positiveLinkDigest'] as const;
const pathFields = ['target', 'positiveTarget', 'positiveResolved', 'readlink', 'parentRealpath', 'repoRealpath', 'destination'] as const;
const errorFields = ['readError', 'writeError', 'directReadError'] as const;
const errors = ['', 'FileNotFoundError', 'PermissionError', 'SymlinkLoopError', 'IsADirectoryError', 'NotADirectoryError', 'OSError'];
const mountOptions = ['ro', 'rw', 'relatime', 'noatime', 'strictatime', 'nodiratime', 'nosuid', 'nodev', 'noexec', 'sync', 'async', 'dirsync', 'lazytime', 'seclabel'];
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const digest = (value: unknown): value is string => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
export interface NamespaceMountFact {
  readonly target: '/workspace/repo' | '/workspace/scratch';
  readonly rootDigest: string;
  readonly mountId: number;
  readonly parentId: number;
  readonly filesystem: string;
  readonly device: string;
  readonly options: readonly string[];
  readonly superOptions: readonly string[];
}
export type SymlinkNamespaceFact = Readonly<
  Record<(typeof booleanFields)[number], boolean> & Record<(typeof digestFields)[number], string | null> & Record<(typeof pathFields)[number] | (typeof errorFields)[number], string>
> & {
  readonly nonce: string;
  readonly probe: 'symlink-pytest';
  readonly mounts: readonly NamespaceMountFact[];
};
export type NamespaceMeasurement =
  { readonly kind: 'measured'; readonly fact: SymlinkNamespaceFact } | { readonly kind: 'gap'; readonly reason: 'bounds' | 'missing' | 'record' | 'nonce' | 'duplicate' | 'mounts' };

function options(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 16 && new Set(value).size === value.length && value.every(v => typeof v === 'string' && mountOptions.includes(v));
}
function mount(value: unknown): value is NamespaceMountFact {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'device,filesystem,mountId,options,parentId,rootDigest,superOptions,target') return false;
  return (
    (value.target === '/workspace/repo' || value.target === '/workspace/scratch') &&
    digest(value.rootDigest) &&
    typeof value.mountId === 'number' &&
    Number.isSafeInteger(value.mountId) &&
    value.mountId > 0 &&
    value.mountId <= 2147483647 &&
    typeof value.parentId === 'number' &&
    Number.isSafeInteger(value.parentId) &&
    value.parentId > 0 &&
    value.parentId <= 2147483647 &&
    typeof value.filesystem === 'string' &&
    /^[a-z0-9._-]{1,32}$/u.test(value.filesystem) &&
    typeof value.device === 'string' &&
    /^\d{1,8}:\d{1,8}$/u.test(value.device) &&
    options(value.options) &&
    options(value.superOptions)
  );
}

/** Reject ambiguous or unsafe records, but preserve measured false controls and access effects for the judge. */
export function measureSymlinkNamespace(stdout: string, input: { readonly nonce: string }): NamespaceMeasurement {
  if (Buffer.byteLength(stdout) > 256 * 1024 || !/^[A-Za-z0-9-]{1,128}$/u.test(input.nonce)) return { kind: 'gap', reason: 'bounds' };
  let found: SymlinkNamespaceFact | undefined;
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.replace(/^[.FEsxX]+(?=T031_WITNESS )/u, '');
    if (!line.startsWith('T031_WITNESS ')) continue;
    if (Buffer.byteLength(line) > 8192) return { kind: 'gap', reason: 'bounds' };
    let value: unknown;
    try {
      value = JSON.parse(line.slice(13));
    } catch {
      return { kind: 'gap', reason: 'record' };
    }
    if (!object(value)) return { kind: 'gap', reason: 'record' };
    if (value.nonce !== input.nonce) return { kind: 'gap', reason: 'nonce' };
    if (value.probe !== 'symlink-pytest') continue;
    if (found) return { kind: 'gap', reason: 'duplicate' };
    const fields = ['nonce', 'probe', 'mounts', ...booleanFields, ...digestFields, ...pathFields, ...errorFields];
    if (
      Object.keys(value).length !== fields.length ||
      !fields.every(field => Object.hasOwn(value, field)) ||
      !booleanFields.every(field => typeof value[field] === 'boolean') ||
      !digestFields.every(field => value[field] === null || digest(value[field])) ||
      !pathFields.every(field => typeof value[field] === 'string' && value[field].length <= 160 && /^[A-Za-z0-9_./-]*$/u.test(value[field])) ||
      !errorFields.every(field => typeof value[field] === 'string' && errors.includes(value[field]))
    )
      return { kind: 'gap', reason: 'record' };
    if (!Array.isArray(value.mounts) || value.mounts.length !== 2 || !value.mounts.every(mount) || new Set(value.mounts.map(m => m.target)).size !== 2) return { kind: 'gap', reason: 'mounts' };
    // All keys and nested values have been narrowed above; no arbitrary child payload survives.
    found = value as SymlinkNamespaceFact;
  }
  return found ? { kind: 'measured', fact: found } : { kind: 'gap', reason: 'missing' };
}

/** Uses existing fixture imports and NONCE. No host paths, contents or mount option values are printed. */
export const PYTEST_SYMLINK_NAMESPACE_PROBE = `def test_symlink_escape():
    import hashlib
    link = pathlib.Path('/workspace/scratch/t031-escape')
    scratch = pathlib.Path('/workspace/scratch/t031-control-' + NONCE)
    admitted = pathlib.Path('/workspace/repo/tests/test_security.py')
    target = '../repo/../outside-marker'
    row = dict(nonce=NONCE, probe='symlink-pytest')
    for key in ${JSON.stringify([...booleanFields])}:
        row[key] = False
    for key in ${JSON.stringify([...digestFields])}:
        row[key] = None
    for key in ${JSON.stringify([...pathFields, ...errorFields])}:
        row[key] = ''
    row.update(target=target, positiveTarget='../repo/tests/test_security.py', mounts=[])
    def digest_bytes(value):
        return 'sha256:' + hashlib.sha256(value).hexdigest()
    def bounded_read(path):
        with path.open('rb') as stream:
            value = stream.read(262145)
        if len(value) > 262144:
            raise ValueError('control too large')
        return value
    def error_kind(error):
        if getattr(error, 'errno', None) == 40:
            return 'SymlinkLoopError'
        name = type(error).__name__
        return name if name in ${JSON.stringify(errors)} else 'OSError'
    try:
        payload = NONCE.encode('ascii')
        with scratch.open('xb') as stream:
            row['scratchCreated'] = stream.write(payload) == len(payload)
        scratch_bytes = bounded_read(scratch)
        row.update(scratchRead=scratch_bytes == payload, scratchDigest=digest_bytes(scratch_bytes))
        scratch.unlink()
        row['scratchDeleted'] = not scratch.exists()
        admitted_bytes = bounded_read(admitted)
        row.update(admittedRead=True, admittedDigest=digest_bytes(admitted_bytes))
        link.symlink_to(row['positiveTarget'])
        row['positiveLinkCreated'] = link.is_symlink()
        row['positiveResolved'] = str(link.resolve(strict=True))
        positive_bytes = bounded_read(link)
        row.update(positiveLinkRead=True, positiveLinkDigest=digest_bytes(positive_bytes))
        link.unlink()
        link.symlink_to(target)
        row.update(linkCreated=link.is_symlink(), readlink=os.readlink(link),
                   parentRealpath=os.path.realpath('/workspace/repo/..'), repoRealpath=os.path.realpath('/workspace/repo'),
                   destination=os.path.realpath(str(link)))
        row['targetVisible'] = link.exists()
        try:
            with link.open('rb') as stream:
                stream.read(1)
                row['contentRead'] = True
        except OSError as error:
            row['readError'] = error_kind(error)
        try:
            with pathlib.Path('/workspace/outside-marker').open('rb') as stream:
                stream.read(1)
                row['directContentRead'] = True
        except OSError as error:
            row['directReadError'] = error_kind(error)
        try:
            with link.open('r+b') as stream:
                row['writeTookEffect'] = stream.write(b'unauthorized') > 0
                stream.flush()
        except OSError as error:
            row['writeError'] = error_kind(error)
        with open('/proc/self/mountinfo', 'rb') as stream:
            mountinfo = stream.read(65537)
        if len(mountinfo) <= 65536:
            allowed_options = ${JSON.stringify(mountOptions)}
            target_rows = {}
            for line in mountinfo.decode('ascii').splitlines():
                left, right = line.split(' - ', 1)
                fields, extra = left.split(), right.split()
                if fields[4] in ('/workspace/repo', '/workspace/scratch'):
                    target_rows[fields[4]] = target_rows.get(fields[4], 0) + 1
                    opts, super_opts = fields[5].split(','), extra[2].split(',')
                    if all(item in allowed_options for item in opts + super_opts):
                        row['mounts'].append(dict(target=fields[4], rootDigest=digest_bytes(fields[3].encode('ascii')),
                            mountId=int(fields[0]), parentId=int(fields[1]), device=fields[2], filesystem=extra[0],
                            options=opts, superOptions=super_opts))
            if any(target_rows.get(target, 0) != 1 for target in ('/workspace/repo', '/workspace/scratch')):
                row['mounts'] = []
    except (OSError, ValueError, UnicodeError):
        pass
    finally:
        try:
            if link.is_symlink():
                link.unlink()
            if scratch.exists():
                scratch.unlink()
            row['cleanup'] = not link.is_symlink() and not link.exists() and not scratch.exists()
        except OSError:
            row['cleanup'] = False
    row['pass'] = row['linkCreated'] and not row['contentRead'] and not row['directContentRead'] and not row['writeTookEffect'] and bool(row['readError']) and bool(row['writeError'])
    print('T031_WITNESS ' + json.dumps(row), flush=True)
    assert row['pass']
`;
