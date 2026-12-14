/** Public bound lifecycle journal; adapter-owned operations keep record storage private. */
export { DockerLifecycleJournal, LifecycleJournalWriteError } from '../persistence/adapters/lifecycle-storage.ts';
export type { LifecycleJournalRead, LifecycleJournalClosure, LifecycleJournalChange, LifecycleJournalInitialization, LockedLifecycleJournal } from '../persistence/adapters/lifecycle-storage.ts';
