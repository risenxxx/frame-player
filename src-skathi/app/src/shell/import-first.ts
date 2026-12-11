// Imported by `main.ts` before the shell and the page: an import from version 1 that was asked for
// before the restart is merged into the stores here, while no module has read one yet
// (`lib/import-v1/pending.ts`). It reads nothing but those stores.
import { applyPending } from '$lib/import-v1/pending';

applyPending();
