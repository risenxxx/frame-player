/**
 * Whether this copy of the player keeps everything beside its own executable,
 * and whether the system points at it.
 *
 * The mode itself is decided natively and is not a preference: a `.portable`
 * file next to the executable, read once, before any path is resolved (see
 * portable.rs). All this module does is report it to the interface and own the
 * one choice that goes with it.
 *
 * That choice is the shell registration. An ordinary installation gets its
 * video associations from the installer; a portable copy has no installer, and
 * Windows has no folder-local way to register — so it registers itself only when
 * the viewer turns the switch on. Off until then (ROADMAP-v2, V2-29): a copy run
 * from a stick leaves the machine as it found it, which version 1's portable
 * copy did not. The preference lives in localStorage, which for a portable copy
 * is inside its own folder, so the answer travels with the copy rather than with
 * the machine — and a copy moved to another folder or another machine takes the
 * registration with it at its next start.
 */

import { portableState, shellHandlerSet, shellHandlerState, type HandlerState } from '$host/system';

import { IS_MAC } from './platform';

const HANDLER_KEY = 'frameplayer.handler';

class Portable {
  /// Whether this copy keeps its state beside its executable.
  active = $state(false);
  /// Where that state is — shown in the settings sheet either way, so that
  /// which of the two modes a given folder is in is never a mystery.
  location = $state('');
  /// The viewer's choice, saved in the folder: register this copy. What the
  /// switch shows and toggles, so a choice can always be taken back, even
  /// while another copy holds the types.
  wanted = $state(false);
  /// Whether every file type opens *this* copy right now, read back from the
  /// registry: with an ordinary installation beside a portable copy, whichever
  /// ran last owns the association. Wanted and not held is said under the
  /// switch; this copy takes the types back at its next start.
  handler = $state(false);
}

export const portable = new Portable();

export async function initPortable() {
  if (IS_MAC) return;
  const state = await portableState().catch((e) => {
    console.warn('portable state failed:', e);
    return null;
  });
  if (!state) return;
  portable.active = state.portable;
  portable.location = state.location;
  // Only a copy nobody installed registers itself. An installation got its
  // associations from the installer, and writing them again would be the player
  // quietly taking over something that is already correct. (Version 1's
  // installer could make an installation that is portable; Velopack's zip is
  // never installed, so `installed` is only a guard here.)
  if (!state.portable || state.installed) return;

  // On only if it was turned on: a first run has nothing stored, and a copy
  // nobody asked to register writes nothing into the machine's registry.
  portable.wanted = localStorage.getItem(HANDLER_KEY) === 'on';
  // Both ways, so the preference is what is true rather than what was once
  // asked for. "On" is every type opening this copy: a registration that
  // stopped part of the way is done again. "Off" is none: a copy that holds
  // any of the types while the switch says off gives them back, which is what
  // makes turning it off reliable even if the moment it was turned off went
  // wrong. In the queue, and with the choice read when its turn comes: a
  // click on the switch while this runs is applied after it, never undone by
  // it.
  await serial(async () => {
    const wanted = portable.wanted;
    const now = await readHandler();
    if (wanted ? now !== 'all' : now !== 'none') {
      await change(wanted);
      await readHandler();
    }
  });
}

/// Bumped before and after every change of the registration: a read that
/// began before a change and answers after it would show the state from before.
let generation = 0;

/// Every change of the registration, one after another in the order asked:
/// the host runs each as a task of its own, and an "off" that overtook an
/// earlier "on" would leave the copy registered under a switch that says off.
let queue: Promise<void> = Promise.resolve();
function serial(job: () => Promise<void>): Promise<void> {
  queue = queue.then(job, job);
  return queue;
}

async function change(on: boolean) {
  generation++;
  await shellHandlerSet({ on }).catch((e) => {
    console.warn('could not change the shell handler:', e);
  });
  generation++;
}

export async function setHandler(on: boolean) {
  localStorage.setItem(HANDLER_KEY, on ? 'on' : 'off');
  portable.wanted = on;
  await serial(async () => {
    await change(on);
    await readHandler();
  });
}

/**
 * The switch's state read again from the registry, changing nothing: another
 * copy may have registered while this one ran. For the settings when they open
 * and when the window comes back to the front.
 */
export async function refreshHandler() {
  if (portable.active) await readHandler();
}

/** On only when every type opens this copy: a partial registration shows off, and the next click finishes it. */
async function readHandler(): Promise<HandlerState> {
  const began = generation;
  const now = await shellHandlerState().catch((): HandlerState => 'none');
  // A change of the registration started or finished meanwhile: its own read follows and is the true one.
  if (began === generation) portable.handler = now === 'all';
  return now;
}
