/**
 * Read-only Docker calls an issued workspace host admits without a B operation scope: daemon identity, container and
 * volume reads, and the two fixed readiness reads (daemon version, image id). Anything else needs a genuine scope.
 */
const READS = ['inspect', 'ls'];

export const observation = (args: readonly string[]): boolean =>
  (args[0] === 'info' && args.length === 1) ||
  (args[0] === 'container' && READS.includes(args[1] ?? '')) ||
  (args[0] === 'volume' && READS.includes(args[1] ?? '')) ||
  // `docker version --format {{.Server.Version}}`: exactly this, no further argument.
  (args.length === 3 && args[0] === 'version' && args[1] === '--format' && args[2] === '{{.Server.Version}}') ||
  // `docker image inspect --format {{.Id}} <image>`: one non-empty, non-option image reference, no further argument.
  (args.length === 5 && args[0] === 'image' && args[1] === 'inspect' && args[2] === '--format' && args[3] === '{{.Id}}' && /^[^-\s]\S*$/u.test(args[4] ?? ''));
