/**
 * How the interface behaves around a fullscreen change, as the host decides it.
 *
 * Off by default, and nothing in this app turns it on: the transition goes
 * through its own black (the veil), and the bars stay as they were. A host that
 * moves the picture through the transition itself turns `hushChrome` on: the
 * bars go before the transition starts and stay away afterwards until the
 * viewer does something that raises them — the state they are in after idling
 * away, whatever the "hide the controls" setting says (`chrome.hushed`).
 *
 * A leaf: `chrome.svelte.ts` reads it and a host's own code writes it, so it
 * imports nothing — a host's module that imported the chrome instead would be
 * a cycle through whatever the chrome imports from it.
 */
export const windowTransition: {
  hushChrome: boolean;
  /// How long after the transition starts a pointer report is not taken for
  /// activity: the window changing under a resting pointer reports a move.
  graceMs: number;
  /// Called before the bars are sent away: the host's chance to take the
  /// interface off at once rather than over the bars' fade.
  begin: (() => void) | null;
  /// The host owns the fullscreen transition: it runs one at a time and,
  /// when more requests come meanwhile, goes on to the last one (an even
  /// number cancels out); while anything runs or waits, `isFullscreen()`
  /// answers the state it is heading to, the window's own state otherwise. The
  /// page then flips its state and asks at once, without its own veil, so that
  /// a second press during a transition is decided against the state just
  /// asked for rather than the one still on screen.
  queued: boolean;
  /// macOS: the host can put fullscreen either in a Space of its own or over
  /// the screen in the Space the window is in, and this tells it which
  /// (`windowPrefs.fsSpace`), for the next way in. Null on a host with one
  /// kind only, and the setting is then not shown.
  fsSpace: ((on: boolean) => void) | null;
  /// Resolves when the fullscreen change last asked for is over: the window
  /// at rest at its new size and whatever `begin` took off the screen back.
  /// The bars that return by themselves (`barsReturn`) wait for it. Null:
  /// `graceMs` after the request stands in.
  settled: (() => Promise<void>) | null;
} = { hushChrome: false, graceMs: 0, begin: null, queued: false, fsSpace: null, settled: null };

/**
 * Whether the bars a fullscreen change sent away come back by themselves once it
 * is over. With a film they do not, in either direction: the viewer's next move,
 * key or touch raises them. Unless the viewer set them never to hide (`never`):
 * then the way out gives them back.
 */
export const barsReturn = (
  leaving: boolean,
  at: { showcase: boolean; startScreen: boolean; never: boolean },
): boolean => at.showcase || (leaving && (at.startScreen || at.never));
