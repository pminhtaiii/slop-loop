/** Explicit controlled-test composition; callers must supply a controlled transport. */
import { resolveRealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { controlledDockerHost } from './docker-volume-spawn.ts';

export function resolveControlledRealTierAssembly(dependencies: RealTierDependencies): ReturnType<typeof resolveRealTierAssembly> {
  if (!dependencies.spawn) throw new Error('controlled assembly requires an explicit test spawn');
  return resolveRealTierAssembly({ ...dependencies, host: controlledDockerHost(dependencies.spawn) });
}
