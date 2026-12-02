// Feature `importV1`: version 1's data, read from where it left it. Not ported: there is none to
// offer, and onboarding's step for it is not in its list (`onboarding-steps.ts`). The port answers
// with what it found and brings the step's own branch in `Onboarding.svelte`.
import { notYet } from './unavailable';

/** What a copy of version 1 left on this computer, as far as it can be imported. */
export interface Version1 {
  /** The folder its data is in. */
  folder: string;
}

/** Version 1's data, or `null`: none here, or this host cannot import it. */
export function findVersion1(): Promise<Version1 | null> {
  return notYet('importV1', 'importV1.find');
}
