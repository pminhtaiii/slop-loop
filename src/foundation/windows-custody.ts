import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { PINNED_SPAWN_ENV_ALLOWLIST, pinnedDockerSpawn, spawnSucceeded } from './docker-spawn.ts';

const IDENTITY = `$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;
$allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544');`;
const CHECK = `$items=@((Get-Item -LiteralPath $d.root -Force));
if($d.children){$items+=@(Get-ChildItem -LiteralPath $d.root -Force -Recurse)}
foreach($item in $items){
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'linked'}
 $a=Get-Acl -LiteralPath $item.FullName;
 if($allowed -notcontains $a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value){throw 'owner'}
 if($d.rootProtected -and $item.FullName -eq $d.root -and -not $a.AreAccessRulesProtected){throw 'inheritance'}
 $full=$false;
 foreach($r in $a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){
  if($r.AccessControlType -ne 'Allow' -or $allowed -notcontains $r.IdentityReference.Value){throw 'access'}
  if($r.IdentityReference.Value -eq $sid.Value -and ($r.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::FullControl) -eq [System.Security.AccessControl.FileSystemRights]::FullControl){$full=$true}
 }
 if(-not $full){throw 'rights'}
}`;
const ACL = `$ErrorActionPreference='Stop';
$d=[Console]::In.ReadToEnd()|ConvertFrom-Json;
${IDENTITY}
if($d.protect){
 $acl=New-Object System.Security.AccessControl.DirectorySecurity;
 $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false);
 foreach($s in $allowed){
  $id=New-Object System.Security.Principal.SecurityIdentifier($s);
  $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow');
  $acl.AddAccessRule($rule);
 }
 Set-Acl -LiteralPath $d.root -AclObject $acl;
}
${CHECK}
[Console]::Out.Write('CUSTODY_OK');`;

// Keep only the interpreter warm. Each request has fresh local variables, a new nonce and fresh ACL reads.
const reader = `$ErrorActionPreference='Stop';
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false);
function Test-Custody($d) {
${IDENTITY}
${CHECK}
}
while ($null -ne ($line=[Console]::ReadLine())) {
 $request=$line | ConvertFrom-Json;
 Test-Custody $request;
 [Console]::WriteLine($request.id);
}`;

function start(executable: string) {
  const env = Object.fromEntries(PINNED_SPAWN_ENV_ALLOWLIST.map(key => [key, process.env[key]]));
  const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', reader], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  // Only the outstanding request timer should keep a short-lived CLI alive.
  child.unref();
  for (const pipe of [child.stdin, child.stdout]) {
    if ('unref' in pipe && typeof pipe.unref === 'function') pipe.unref();
  }
  let pending: ((ok: boolean) => void) | undefined;
  let idle: NodeJS.Timeout | undefined;
  let output = '';
  let expected = '';
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    child.kill();
    pending?.(false);
  }
  child.once('error', close);
  child.once('close', close);
  child.stdin.on('error', close);
  child.stdout.on('error', close);
  child.stdout.setEncoding('ascii');
  child.stdout.on('data', (chunk: string) => {
    output += chunk;
    if (!pending || !expected.startsWith(output)) return close();
    if (output === expected) pending(true);
  });
  return {
    executable,
    get available() {
      return !closed && !pending;
    },
    get busy() {
      return Boolean(pending);
    },
    read(input: object) {
      clearTimeout(idle);
      const id = randomUUID();
      expected = id + '\r\n';
      output = '';
      return new Promise<boolean>(resolve => {
        const timer = setTimeout(close, 60000);
        pending = ok => {
          clearTimeout(timer);
          pending = undefined;
          if (ok) idle = setTimeout(close, 10000).unref();
          resolve(ok);
        };
        child.stdin.write(JSON.stringify({ ...input, id }) + '\n');
      });
    },
  };
}

let worker: ReturnType<typeof start> | undefined;
export async function windowsCustody(root: string, protect: boolean, children: boolean, rootProtected: boolean): Promise<void> {
  const windows = process.env['SystemRoot'];
  if (!windows || !isAbsolute(windows)) throw new Error('custody-platform-unsupported');
  const executable = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const input = { root, protect, children, rootProtected };
  if (!protect && !worker?.busy) {
    if (!worker?.available || worker.executable !== executable) worker = start(executable);
    if (!(await worker.read(input))) throw new Error('private-custody-unverified');
    return;
  }
  const result = await pinnedDockerSpawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ACL], {
    timeoutMs: 60000,
    maxOutputBytes: 512 * 1024,
    stdin: JSON.stringify(input),
  });
  if (!spawnSucceeded(result) || result.stdout !== 'CUSTODY_OK') throw new Error('private-custody-unverified');
}
