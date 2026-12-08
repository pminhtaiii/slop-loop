/** Strict byte observations of existing volumes; no workspace binding or continuation authority. */
import { computeCanonicalSha256, isCanonicalRelativePath } from '../contracts/foundation/uc03.ts';
import type { StructuredSpawn } from './docker-controller.ts';
import type { RepositoryHelperRunner } from './docker-repository-mirror.ts';
import { computeFileDigest, DEFAULT_MAX_OUTPUT_BYTES } from './docker-workspace-policy.ts';
import type { CanonicalRepositorySnapshot, CanonicalSnapshotEntry, DockerProfile } from './docker-workspace-types.ts';

const MAX_ENTRIES = 10_000;
const MAX_READ_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const INVALID = 'VOLUME_MEASUREMENT_INVALID';

// Descriptor-relative opens reject links at every descent; bounded reads never wait on special files.
function measurementScript(maxOutputBytes: number): string {
  return [
    'import base64,json,os,stat,sys',
    `MAX_ENTRIES=${MAX_ENTRIES}; MAX_BYTES=${MAX_READ_BYTES}; MAX_OUTPUT=${maxOutputBytes}`,
    'entries=[]; total=0',
    'def walk(directory,prefix):',
    '  global total',
    '  with os.scandir(directory) as children:',
    '    for child in children:',
    '      path=prefix+child.name',
    "      if len(path.encode('utf-8'))>4096 or len(entries)>=MAX_ENTRIES: raise ValueError()",
    '      before=os.stat(child.name,dir_fd=directory,follow_symlinks=False)',
    '      isdir=stat.S_ISDIR(before.st_mode)',
    '      if not isdir and (not stat.S_ISREG(before.st_mode) or before.st_nlink!=1): raise ValueError()',
    '      flags=os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|(os.O_DIRECTORY if isdir else 0)',
    '      fd=os.open(child.name,flags,dir_fd=directory)',
    '      try:',
    '        current=os.fstat(fd)',
    '        if (before.st_dev,before.st_ino,before.st_mode)!=(current.st_dev,current.st_ino,current.st_mode): raise ValueError()',
    '        if isdir:',
    "          entries.append({'path':path,'kind':'directory'})",
    "          walk(fd,path+'/')",
    '        else:',
    '          if not stat.S_ISREG(current.st_mode) or current.st_nlink!=1 or current.st_size>MAX_BYTES-total: raise ValueError()',
    '          with os.fdopen(os.dup(fd),"rb") as handle:',
    '            content=handle.read(MAX_BYTES-total+1)',
    '          total+=len(content)',
    '          after=os.fstat(fd)',
    '          if total>MAX_BYTES or len(content)!=current.st_size or (after.st_size,after.st_mtime_ns,after.st_ctime_ns)!=(current.st_size,current.st_mtime_ns,current.st_ctime_ns): raise ValueError()',
    "          entries.append({'path':path,'kind':'regular','content':base64.b64encode(content).decode('ascii')})",
    '      finally:',
    '        os.close(fd)',
    'try:',
    "  root=os.open('/workspace/repo',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)",
    '  try:',
    "    walk(root,'')",
    '  finally:',
    '    os.close(root)',
    "  output=json.dumps({'version':1,'complete':True,'entries':entries},ensure_ascii=True)",
    '  if len(output)+1>MAX_OUTPUT: raise ValueError()',
    '  print(output)',
    'except Exception:',
    '  sys.exit(2)',
  ].join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function parseManifest(stdout: string): CanonicalRepositorySnapshot {
  const parsed = parseJson(stdout, INVALID);
  if (
    !isRecord(parsed) ||
    !exactKeys(parsed, ['version', 'complete', 'entries']) ||
    parsed['version'] !== 1 ||
    parsed['complete'] !== true ||
    !Array.isArray(parsed['entries']) ||
    parsed['entries'].length > MAX_ENTRIES
  )
    throw new Error(INVALID);
  const paths = new Map<string, { path: string; kind: string }>();
  const entries: CanonicalSnapshotEntry[] = [];
  let totalBytes = 0;
  for (const item of parsed['entries'] as readonly unknown[]) {
    if (!isRecord(item)) throw new Error(INVALID);
    const path = item['path'];
    const kind = item['kind'];
    if (
      typeof path !== 'string' ||
      !path.isWellFormed() ||
      path.normalize('NFC') !== path ||
      !isCanonicalRelativePath(path) ||
      Buffer.byteLength(path) > 4096 ||
      (kind !== 'regular' && kind !== 'directory') ||
      paths.has(path.toLowerCase())
    )
      throw new Error(INVALID);
    paths.set(path.toLowerCase(), { path, kind });
    if (kind === 'directory') {
      if (!exactKeys(item, ['path', 'kind'])) throw new Error(INVALID);
      continue;
    }
    const encoded = item['content'];
    if (!exactKeys(item, ['path', 'kind', 'content']) || typeof encoded !== 'string' || encoded.length > 4 * Math.ceil((MAX_READ_BYTES - totalBytes) / 3)) throw new Error(INVALID);
    const content = Buffer.from(encoded, 'base64');
    totalBytes += content.length;
    if (content.toString('base64') !== encoded || totalBytes > MAX_READ_BYTES) throw new Error(INVALID);
    entries.push({ path, kind, content, digest: computeFileDigest(content) });
  }
  for (const { path } of paths.values()) {
    const segments = path.split('/');
    for (let end = 1; end < segments.length; end++) {
      const ancestor = segments.slice(0, end).join('/');
      const parent = paths.get(ancestor.toLowerCase());
      if (parent?.kind !== 'directory' || parent.path !== ancestor) throw new Error(INVALID);
    }
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    canonicalRevisionDigest: computeCanonicalSha256(
      entries
        .map(item => `${item.path}\0${item.digest}\n`)
        .sort()
        .join(''),
    ),
    entries,
  };
}

function parseJson(text: string, code: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(code);
  }
}

/** Inspection and mount are separate daemon operations: this does not prevent volume substitution/autocreation. */
export async function measureRepositoryVolume(volumeId: string, profile: DockerProfile, spawn: StructuredSpawn, run: RepositoryHelperRunner): Promise<CanonicalRepositorySnapshot> {
  const refused = 'VOLUME_MEASUREMENT_INSPECT_REFUSED';
  // Subprocess errors can contain repository bytes; translate them without retaining the raw cause.
  const inspection = await spawn('docker', ['volume', 'inspect', volumeId], { timeoutMs: 30_000, maxOutputBytes: 64 * 1024 }).catch(() => {
    throw new Error(refused);
  });
  if (inspection.timedOut || inspection.cancelled || inspection.truncated || inspection.exitCode !== 0 || Buffer.byteLength(inspection.stdout) + Buffer.byteLength(inspection.stderr) > 64 * 1024)
    throw new Error(refused);
  const volumes = parseJson(inspection.stdout, refused);
  if (!Array.isArray(volumes) || volumes.length !== 1 || !volumes[0] || typeof volumes[0] !== 'object' || volumes[0].Name !== volumeId) throw new Error(refused);
  const limits = profile.limits;
  const maxOutputBytes = Math.min(limits.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES);
  const result = await run(
    {
      user: profile.user,
      memoryBytes: limits.maxMemoryBytes,
      cpus: limits.maxCpuCores,
      pids: limits.maxPids,
      mounts: [{ source: volumeId, target: '/workspace/repo', readOnly: true, noCopy: true }],
      tail: ['python3', '-c', measurementScript(maxOutputBytes)],
    },
    { timeoutMs: limits.timeoutMs, maxOutputBytes },
  ).catch(() => {
    throw new Error('VOLUME_MEASUREMENT_HELPER_FAILED');
  });
  if (result.timedOut || result.cancelled || result.truncated || result.exitCode !== 0 || Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > maxOutputBytes)
    throw new Error('VOLUME_MEASUREMENT_HELPER_FAILED');
  return parseManifest(result.stdout);
}
