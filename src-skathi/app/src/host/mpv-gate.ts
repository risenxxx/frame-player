// What happens to the page's calls into mpv while there is no mpv yet.
//
// mpv is created on the first open of something to play, not at start: on the start screen it has
// nothing to do, and a core with its Lua scripts, its render thread, its GPU context and the host's
// threads that poll it cost a few hundred wakeups a second and a share of a core for as long as the
// start screen stands (measured on macOS). Until it is up, `mpv.ts` routes every call through here:
//
// - a property written (`setProperty`, or the `set` command) is held, the last value per name, and
//   written right after mpv is initialized, in the order the names were first written. What the
//   settings change on the start screen is therefore in force for the first file, as it was when
//   mpv was already there to take it.
// - an open (`loadfile`, `loadlist`) creates mpv first, through whatever the page registered.
// - any other command has nothing to act on (no file, no playlist, no filter chain the page does
//   not put back itself at creation) and resolves without effect, as it would have done nothing
//   visible on an idle mpv either. A toggle is a command (`cycle`), so it is dropped, never replayed
//   onto a state it was not computed against.
// - a read is the caller's to answer: `mpv.ts` refuses it, as the host refuses one before `init`,
//   and every reader already has its fallback for that.
//
// Pure (no host, no page), so the order of what is held and replayed is tested on its own.

export class MpvGate {
  /** mpv is initialized: calls go straight through. */
  up = false;
  /** Held writes by property name, in the order each name was first written. */
  #held = new Map<string, () => void>();
  #create: (() => Promise<unknown>) | null = null;

  /** Who creates mpv when an open arrives before it exists (the page's `startPlayer`). */
  creator(create: () => Promise<unknown>): void {
    this.#create = create;
  }

  /** A write before mpv exists: kept until it does, replacing an earlier write of the same name. */
  hold(name: string, write: () => void): void {
    // A later write of a name keeps that name's place: what is replayed is one write per name,
    // and two names written in turn keep the order they were first written in.
    this.#held.set(name, write);
  }

  /** How many writes wait (for the tests and the diagnostics). */
  get pending(): number {
    return this.#held.size;
  }

  /** An open before mpv exists: create it and wait. Resolves even when creation failed. */
  async create(): Promise<void> {
    if (this.up || !this.#create) return;
    await this.#create().catch(() => {});
  }

  /**
   * mpv was just initialized: from now on calls go straight through, and what was held is written
   * now, before anything else is sent. Each write is started in turn with nothing between them —
   * a host call runs its native side before it returns (`calls.ts`) — so no write the page makes
   * meanwhile can land in the middle of the replay.
   */
  opened(): void {
    this.up = true;
    const held = [...this.#held.values()];
    this.#held.clear();
    for (const write of held) write();
  }

  /** mpv was destroyed: back to holding. */
  closed(): void {
    this.up = false;
  }
}
