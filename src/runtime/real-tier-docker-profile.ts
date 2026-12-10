/** Translate the validated host image and bounds into the foundation launch profile. */
import type { RealTierProfile } from './real-tier-profile.ts';
import type { RealTierUnavailable } from './real-tier-assembly.ts';
import type { DockerProfile } from '../foundation/docker-workspace-types.ts';
import { validateDockerProfile } from '../foundation/docker-workspace-policy.ts';
/** The profile's image as the pinned Docker profile the controller and executor both validate. */
export function dockerProfileOf(profile: RealTierProfile): DockerProfile | RealTierUnavailable {
  const candidate: DockerProfile = {
    profileId: profile.image.label,
    image: profile.image.base,
    imageDigest: profile.image.imageId,
    user: profile.image.user,
    readOnlyRootFilesystem: true,
    network: 'none',
    limits: {
      timeoutMs: profile.limits.commandTimeoutMs,
      maxMemoryBytes: profile.limits.memoryBytes,
      maxCpuCores: profile.limits.cpus,
      maxPids: profile.limits.processes,
      maxOutputBytes: profile.limits.outputBytes,
    },
    // Per-task mounts are supplied and validated by the command plan.
    mounts: [],
  };
  const validated = validateDockerProfile(candidate);
  return validated.ok ? validated.value : Object.freeze({ status: 'unavailable', reasonCode: 'profile-image-invalid', path: '$.image' });
}

