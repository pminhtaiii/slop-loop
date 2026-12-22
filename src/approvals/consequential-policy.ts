/** Mandatory teacher-rubric risks; classification grants no executor capability. */
import type { ApplyPatchAction, PermissionClass, RunCommandAction } from '../contracts/foundation/uc03.ts';
import type { PolicyProfile } from '../contracts/approvals/contracts.ts';
import type { PolicyFacts } from './policy-v01.ts';

/** Share command identity recognition with the base policy, including Windows launchers. */
export function commandExecutableName(executable: string): string {
  return (
    executable
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/\.(?:exe|cmd|bat)$/i, '')
      .toLowerCase() ?? ''
  );
}

export function isPythonExecutable(name: string): boolean {
  return /^(?:pythonw?[\d.]*|py)$/.test(name);
}

/** Profile limits may tighten the teacher's five-file ceiling, never relax it. */
export function requiresPatchApproval(action: ApplyPatchAction, patch: NonNullable<PolicyFacts['patch']>, profile: PolicyProfile): boolean {
  return (
    patch.dependencyChange ||
    patch.deletion ||
    patch.structuralChange ||
    patch.sensitiveConfiguration ||
    patch.fileCount > Math.min(5, profile.patchBreadth.maxFiles) ||
    patch.addedDeletedLines > profile.patchBreadth.maxAddedDeletedLines ||
    action.targetPaths.some(path => teacherSensitivePath(path) || profile.sensitivePaths.some(sensitive => path === sensitive || path.startsWith(`${sensitive}/`)))
  );
}

/** Conservative built-in sensitive paths supplement, rather than replace, host policy. */
export function teacherSensitivePath(path: string): boolean {
  const parts = path.toLowerCase().split('/');
  const name = parts.at(-1) ?? '';
  return (
    (parts[0] === '.github' && parts[1] === 'workflows') ||
    [
      '.gitlab-ci.yml',
      'jenkinsfile',
      'pyproject.toml',
      'setup.py',
      'setup.cfg',
      'pipfile',
      'pipfile.lock',
      'poetry.lock',
      'uv.lock',
      'package.json',
      'package-lock.json',
      'yarn.lock',
      'pnpm-lock.yaml',
    ].includes(name) ||
    /^requirements(?:[._-].*)?\.txt$/.test(name) ||
    parts.some(part => /^(?:auth|authentication|authorization|security)(?:[._-]|$)/.test(part))
  );
}

/** Git defaults/options must not conceal a protected destination or bypass action consent. */
export function consequentialCommandPermission(action: RunCommandAction): PermissionClass | null {
  const executable = commandExecutableName(action.executable);
  const args = action.argv;
  if (executable === 'git') {
    if (args[0]?.startsWith('-')) return 'FORBIDDEN';
    if (args[0] === 'commit') return 'APPROVAL_REQUIRED';
    if (args[0] !== 'push') return ['status', 'diff', 'log', 'show', 'rev-parse'].includes(args[0] ?? '') ? null : 'APPROVAL_REQUIRED';
    // Require one named remote and a fully explicit non-force destination refspec.
    const remote = args[1];
    const refspec = args[2];
    if (args.length !== 3 || !remote || !/^[A-Za-z][A-Za-z0-9._-]*$/.test(remote) || !refspec) return 'FORBIDDEN';
    const match = /^(?:HEAD|refs\/heads\/[A-Za-z0-9_./-]+):refs\/heads\/([A-Za-z0-9_./-]+)$/.exec(refspec);
    const branch = match?.[1];
    if (!branch || branch.includes('..') || branch.includes('//') || branch.endsWith('/') || branch.endsWith('.') || branch.endsWith('.lock')) return 'FORBIDDEN';
    return ['main', 'master', 'development'].includes(branch.toLowerCase()) ? 'FORBIDDEN' : 'APPROVAL_REQUIRED';
  }
  const moduleIndex = args.indexOf('-m');
  if (/^pip[\d.]*$/.test(executable) || (isPythonExecutable(executable) && moduleIndex >= 0 && args[moduleIndex + 1] === 'pip')) return 'APPROVAL_REQUIRED';
  // Include aliases, global flags and default install; an allowlist cannot waive consent.
  if (['npm', 'pnpm', 'yarn', 'uv', 'poetry', 'pipx'].includes(executable ?? '')) return 'APPROVAL_REQUIRED';
  return null;
}
