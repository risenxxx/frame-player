/**
 * `frameplayer://join/<code>` — an invitation somebody clicked — and a
 * `magnet:` link clicked in a browser.
 *
 * The link exists because a room code alone is a thing to be dictated, and
 * because "click this and you are watching with me" is the whole of what a
 * viewer wants to do with it. What it deliberately is *not* is a way to reach
 * anything else: exactly two shapes are understood, and everything else is
 * ignored in silence rather than guessed at. A scheme is a surface any page on
 * the internet can aim at, so it may only ever do the one harmless thing — open
 * a dialog with something typed into it.
 *
 * A magnet obeys the same bargain. Opening one is not harmless: it stops what
 * is playing and announces this machine's address to a swarm the *page* chose,
 * and once a browser has been told to "always allow" the scheme, a page can
 * fire it without a click. So a magnet raises the link box with the magnet in
 * the field, and the viewer's "Open" is what starts it. Whether the magnet is a
 * valid one is left to the same path a pasted one takes — a link that cannot
 * work fails there, with the same words, rather than at a second parser here.
 *
 * Which is also why joining is **offered and not performed**. A link that
 * silently pulled a viewer out of what they were watching and into a stranger's
 * room would be a far worse bargain than one extra click, and the dialog is
 * where the room's server address lives anyway — a link naming a relay this
 * player has never heard of has to be looked at rather than obeyed.
 *
 * The scheme is version 2's own, `frameplayer2://`: version 1 keeps
 * `frameplayer://`, and two applications declaring one scheme leave it to the
 * system which of them a link opens. A link in version 1's spelling is still
 * read here, since the code in it is the same code; it only never arrives from
 * the system.
 *
 * Two arrivals, one handler. On macOS the link is an Apple Event the host
 * keeps beside the files it is opened with; on Windows it is the argument of a
 * second process, which the single instance hands to the running one. `$host/app`
 * makes one subscription of the two (`onOpenUrl`), and `launchUrls` is the link
 * that started the player.
 *
 * A `magnet:` clicked in a browser is not handed to this player yet on either
 * system (`magnetLinks` in the host's table): the code for it is here, and
 * `takeLaunchMagnet` answers nothing.
 */

import { launchUrls, onOpenUrl, registerLinkScheme, takeLaunchMagnet } from '$host/app';

import { CODE_LENGTH, normalizeCode } from './protocol';

/// The code a link asked for, waiting to be offered. Read by the page, which
/// raises the room dialog; cleared when it does.
class Invite {
  code = $state('');
  /// A magnet a link asked to open, waiting for the page to put it in the
  /// link box; cleared when it does. Assigned rather than queued, so the same
  /// link arriving twice — the plugin's event and `getCurrent` on a cold
  /// start — offers it once.
  magnet = $state('');
}

export const invite = new Invite();

/** The player's own scheme, and version 1's, whose links carry the same code. */
const SCHEME = /^frameplayer2?:\/\//i;

/**
 * The one shape understood: `frameplayer2://join/<code>` (or version 1's
 * `frameplayer://join/<code>`).
 *
 * Returns '' for anything else — another scheme, another action, a code that
 * cannot exist. Exported for its test, because this is the parser that decides
 * what an arbitrary string from the outside world may do to the player.
 */
export function codeFromLink(raw: string): string {
  const text = raw.trim();
  const scheme = SCHEME.exec(text);
  if (!scheme) return '';
  // Deliberately not `new URL`: for a custom scheme it puts the first segment
  // in `hostname` on one engine and in `pathname` on another, and a parser that
  // disagrees with itself across platforms is how a link works on macOS and
  // does nothing on Windows.
  const rest = text.slice(scheme[0].length);
  const match = /^join\/+([^/?#]+)/i.exec(rest);
  if (!match) return '';
  // `decodeURIComponent` throws on a malformed escape — a lone `%`, a truncated
  // sequence — and this runs inside the deep-link handler, so an exception here
  // would take down the delivery of every link rather than ignoring one. The
  // undecoded text is worth trying anyway: it is what a sender that escaped
  // nothing produced.
  let decoded = match[1];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep it as it arrived
  }
  const code = normalizeCode(decoded);
  return code.length === CODE_LENGTH ? code : '';
}

/**
 * A `magnet:` link, trimmed, or '' for anything else.
 *
 * The scheme and nothing more: what is inside is the torrent engine's to judge,
 * exactly as it is for a magnet pasted into the box. Exported for its test.
 */
export function magnetFromLink(raw: string): string {
  const text = raw.trim();
  return /^magnet:\?/i.test(text) ? text : '';
}

function offer(urls: readonly string[]) {
  for (const url of urls) {
    const magnet = magnetFromLink(url);
    if (magnet) {
      invite.magnet = magnet;
      return;
    }
    const code = codeFromLink(url);
    if (code) {
      invite.code = code;
      return;
    }
  }
}

/**
 * Start listening, and pick up a link that opened the player.
 *
 * `getCurrent` is not the same question as the event: a cold start from a link
 * has already delivered it before any of this runs, and without asking, the
 * first launch from an invitation would be the one case that silently did
 * nothing.
 */
export async function initDeepLinks() {
  // An installed copy on Windows registers its scheme here, at each start, so a
  // link works after an update moved the executable; the bundle declares it on
  // macOS. A scheme somebody else holds is refused, and that is not an error.
  await registerLinkScheme().catch(() => {});

  // One subscription for both arrivals.
  onOpenUrl((urls) => offer(urls));

  const current = await launchUrls().catch(() => null);
  if (current) offer(current);
  // A cold start from a magnet (see the top of this file).
  const magnet = await takeLaunchMagnet<string | null>().catch(() => null);
  if (magnet) offer([magnet]);
}
