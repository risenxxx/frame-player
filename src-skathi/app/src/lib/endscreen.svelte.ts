/**
 * The end of a file, and the offers the player makes around it.
 *
 * `keep-open=always` parks mpv on the last frame of *every* entry rather than
 * only the last one, so the moment a file ends belongs to us: the end screen,
 * the countdown, and the wrap of a repeating queue — which mpv's own
 * `loop-playlist` can no longer perform, because mpv never advances at all.
 * Repeat-one never gets here: mpv loops the file internally and eof is never
 * reached.
 *
 * The skip button lives here too, and not because it is the end of the file —
 * an opening is at the beginning. It is here because it is the same kind of
 * thing: something the player offers and the viewer may take, `Enter` answers
 * either of them, and on the last chapter the skip offer *becomes* the end
 * screen's next entry. Splitting them would put that hand-off across a module
 * boundary.
 *
 * Like the window shell, this takes its inputs rather than reaching for them:
 * `chrome.overlayOpen` is how it knows a menu is covering the video, so it never
 * has to import a dialog.
 */

import { autoLeft, autoStep, travelStep, type AutoSkip, type Travel } from './auto-skip';
import { chrome } from './chrome.svelte';
import { curtain } from './curtain.svelte';
import { secondsLeft } from './end-layout';
import { samePath } from './format';
import { frameStep } from './frame-step.svelte';
import { t } from './i18n.svelte';
import { osd, showOsd } from './osd.svelte';
import { creditsOf, introOf, type FoundSpan } from './skip-detect.svelte';
import { skipLog } from './skip-log';
import { jumpToChapter, openEntry, playback, seekToTime } from './playback.svelte';
import { chapterAt, player, skipKind, type Chapter, type SkipKind } from './player.svelte';
import { ADVANCE_MS, ensurePoster, growFolderQueue, neighbour, onFolderGrew, playlist, type PlaylistEntry } from './playlist.svelte';
import { step } from './step-engine.svelte';
import { wire } from './sync/wire.svelte';

/// Fetch the poster this many seconds before the end, so the card is not blank
/// at the moment it appears. One decode, and only when a queue exists.
const POSTER_LEAD = 20;

/// How long a skip offer stays up, in seconds — bounded at both ends and never
/// a bare constant. Longer than the few seconds it started at, because the
/// decision lands when you recognize the music rather than at the first frame,
/// and a window that short took the offer away while its reason was still on
/// screen. Shorter than the chapter itself, because an offer that sits over the
/// picture for a whole minute stops reading as an offer. And never longer than
/// the chapter: a five-second bumper must not leave a button hanging for three
/// times as long as the thing it offers to skip — which also keeps a title the
/// detector misreads ("Introduction" on a two-hour lecture) from producing
/// anything worse than a brief button.
const SKIP_MAX_WINDOW = 20;

/// The last moments are faded out rather than cut, so the button leaves the way
/// it arrived. In seconds, matched by the CSS transition.
const SKIP_FADE = 0.6;

/// `skipUsed` for an opening or credits found without chapters, which have no
/// index of their own. -1 is "none used".
const FOUND_INTRO = -2;
const FOUND_CREDITS = -3;

/// Is the position still inside what the skip button was last used on?
function insideSkipped(pos: number): boolean {
  if (endOfFile.skipUsed === FOUND_INTRO) {
    const found = introOf(player.filePath);
    return !!found && pos >= found.start && pos < found.end;
  }
  if (endOfFile.skipUsed === FOUND_CREDITS) {
    const found = creditsOf(player.filePath);
    return !!found && pos >= found.start && (creditsReachEnd(found.end) || pos < found.end);
  }
  return chapterAt(pos)?.index === endOfFile.skipUsed;
}

/// What the skip button offers, and where taking it leads: a chapter, a time
/// (an opening found by its sound), or the next entry of the queue.
interface SkipHint {
  kind: SkipKind;
  /// What `skipUsed` becomes once it is taken.
  from: number;
  /// Where what it offers to skip begins: the countdown that takes it by
  /// itself starts only when the film plays into it (`auto-skip.ts`).
  start: number;
  /// Where it ends: the place the skip leads, or the end of the file.
  end: number;
  chapter: Chapter | null;
  to: number | null;
  entry: PlaylistEntry | null;
  left: number;
  fade: number;
}

/// How much of an offer's time on screen is left at `now`, as the button's two
/// readouts; null outside it. The offer is over what runs from `start` to
/// `end` and is first shown at `shown`: `start`, or later for one that was
/// found while it was already playing. A countdown running on it holds it up
/// for as long as playback is inside what it skips — an offer that appeared
/// late would otherwise leave in the middle of its own countdown, or between
/// the moment it is due and the position report that takes it, which a busy
/// interface can hold back by seconds. The countdown ends on that report
/// (taken, stopped, or no longer to be taken), and the hold with it.
function offerWindow(from: number, shown: number, end: number, now: number): { left: number; fade: number } | null {
  if (now < shown) return null;
  const span = Math.min(end - shown, SKIP_MAX_WINDOW);
  if (span <= 0) return null;
  let until = shown + span;
  const auto = endOfFile.auto;
  if (auto && auto.from === from) until = end;
  const left = until - now;
  if (left <= 0) return null;
  return { left: Math.min(1, left / span), fade: Math.min(1, left / SKIP_FADE) };
}

/// Where a found stretch is first offered: its start, or where playback was
/// when it was found, for as long as playback is past that.
function shownFrom(found: FoundSpan, now: number): number {
  return found.late !== undefined && now >= found.late ? found.late : found.start;
}

/// Where an offer of the next file is first shown: `shown`, or where playback
/// was when that file arrived, for as long as playback is past that.
function shownWithNext(shown: number, now: number): number {
  const late = endOfFile.nextLate;
  return late !== null && now >= late ? Math.max(shown, late) : shown;
}

/// The offer over an opening found by its sound (`skip-detect.svelte.ts`), for a file
/// without chapters: the same window and the same fade as a chapter's.
function foundIntroHint(now: number, used: number): SkipHint | null {
  const found = introOf(player.filePath);
  if (!found || used === FOUND_INTRO || now >= found.end) return null;
  const window = offerWindow(FOUND_INTRO, shownFrom(found, now), found.end, now);
  if (!window) return null;
  return { kind: 'intro', from: FOUND_INTRO, start: found.start, end: found.end, chapter: null, to: found.end, entry: null, ...window };
}

/// Found credits this close to the end of the file run to it: the host and mpv
/// can disagree on a duration by a frame or two.
const CREDITS_END_SLACK = 1;

function creditsReachEnd(end: number): boolean {
  return end >= playback.duration - CREDITS_END_SLACK;
}

/// The offer over closing credits found by their song or the picture
/// (`skip-detect.svelte.ts`): the next entry, as a last chapter of credits
/// offers. Without a different file next there is nothing to propose — the end
/// screen comes on its own. Credits with a scene after them are skipped to that
/// scene instead, as an opening is.
function foundCreditsHint(now: number, used: number): SkipHint | null {
  const found = creditsOf(player.filePath);
  if (!found || used === FOUND_CREDITS) return null;
  const toEnd = creditsReachEnd(found.end);
  const after = toEnd ? neighbour(1) : null;
  if (toEnd && (!after || after.path === player.filePath || after.index === player.playlistPos)) return null;
  const end = toEnd ? playback.duration : found.end;
  if (now >= end) return null;
  const shown = toEnd ? shownWithNext(shownFrom(found, now), now) : shownFrom(found, now);
  const window = offerWindow(FOUND_CREDITS, shown, end, now);
  if (!window) return null;
  return { kind: 'credits', from: FOUND_CREDITS, start: found.start, end, chapter: null, to: toEnd ? null : found.end, entry: after, ...window };
}

class EndOfFile {
  /// The countdown to the next entry is running.
  advancing = $state(false);
  /// Bumped per countdown so the CSS bar restarts instead of inheriting a
  /// finished animation.
  seq = $state(0);
  /// Whole seconds left of the countdown, as the next card says them.
  left = $state(0);

  /// Chapter whose button has already been used, muted until playback is
  /// genuinely elsewhere. Without it the button lingers for the ~100 ms until
  /// mpv reports the new position, which is long enough for a second click to
  /// skip a chapter the viewer never saw. It is a race guard and nothing more:
  /// coming back to an opening on purpose has to offer the button again.
  skipUsed = $state(-1);

  /// The skip that takes itself, while its countdown runs (`auto-skip.ts`).
  auto = $state<AutoSkip | null>(null);
  /// The offers whose countdown the viewer stopped ("Watch credits", Escape):
  /// each stays a plain button for the rest of this file.
  autoRefused = $state<number[]>([]);
  /// Where playback was when the next file arrived during credits that lead
  /// to it: the offer is first shown there, its usual window having passed
  /// with nothing to offer. Null when the file was there in time.
  nextLate = $state<number | null>(null);

  /// What the skip button shows of a running countdown: seconds for its label
  /// and a share for its fill. Null with no countdown, or one for another
  /// offer than the one on screen.
  autoShown = $derived.by(() => {
    const a = this.auto;
    if (!a || this.hint?.from !== a.from) return null;
    return autoLeft(a, playback.position);
  });

  /// The viewer put the end screen away to look at the last frame. Lasts until
  /// this ending is over — a rewind out of it or the next file (`resetEnd`) —
  /// so the next ending offers the cards again.
  dismissed = $state(false);

  /// Not while the frame stepper has mpv decoding backward: there the start of
  /// the file is what mpv calls its end.
  ended = $derived(player.hasFile && player.eofReached && !frameStep.reverse);
  /// The cards are on screen. `ended` stays the fact about the file: the
  /// controls still treat a dismissed ending as an ending.
  shown = $derived(this.ended && !this.dismissed);
  next = $derived(this.ended ? neighbour(1) : null);
  prev = $derived(this.ended ? neighbour(-1) : null);

  hint = $derived.by((): SkipHint | null => {
    if (!player.hasFile || step.on) return null;
    if (chrome.overlayOpen) return null;
    // The end screen makes the same offer: the last chapter's button was still
    // up, and over the cards, for its last hundredths.
    if (this.shown) return null;
    // **Whose clock.** While casting, the local player is parked paused on the
    // frame it handed over, so every one of these readings is frozen and the
    // button never appears — until something moves mpv, and then it appears at
    // the wrong moment. `playback.position` is whoever is actually playing.
    const now = playback.position;
    // What was found here belongs to the file mpv has open. While casting, mpv
    // opens the next entry before the television switches to it, so the two
    // can disagree for a moment: no offer from it then.
    if (!player.hasChapters) {
      return playback.remote ? null : (foundIntroHint(now, this.skipUsed) ?? foundCreditsHint(now, this.skipUsed));
    }
    // From the position rather than the `chapter` mirror: the mirror lags a
    // seek, and the elapsed time below has to be measured against the same
    // chapter the button would skip.
    const here = chapterAt(now);
    if (!here || here.index === this.skipUsed) return null;
    const kind = skipKind(here);
    if (!kind) return null;
    // Where the offer leads. Inside the file it is the next chapter; on the
    // LAST chapter — closing credits, nearly always — there is nowhere left to
    // seek, so the offer becomes the next entry in the queue. Without one there
    // is nothing to propose and no button.
    //
    // **And the next entry has to be a different file.** `neighbour` answers
    // "what plays next", which under repeat is legitimately *this* file again:
    // with one entry and repeat-all it wraps straight back to index 0, and it
    // does the same from a stale `playlist-pos` of -1 (mirrors go stale, see
    // gotcha 3). Either way the credits of a lone episode grew a "Следующая
    // серия" button that restarted what was already playing. The two questions
    // are genuinely different — repeating one file is what "repeat all" on a
    // one-entry queue means, so the fix belongs here and not in `neighbour` —
    // and it is settled two ways because they fail differently: the index is
    // the thing that is stale in the second case, and `filePath` is mpv's own
    // answer to "what is open". Either of them calling it the same file is
    // enough to withdraw the offer — a queue holding one file twice is the only
    // thing that costs, and suppressing a button that would reopen an identical
    // file is not a loss.
    const chapter = player.chapters[here.index + 1] ?? null;
    const after = chapter ? null : neighbour(1);
    const sameFile =
      after && (after.path === player.filePath || after.index === player.playlistPos);
    const entry = after && !sameFile ? after : null;
    if (!chapter && !entry) return null;
    // The last chapter ends where the file does.
    const ends = chapter ? chapter.time : playback.duration;
    if (ends <= here.time) return null;
    const window = offerWindow(here.index, entry ? shownWithNext(here.time, now) : here.time, ends, now);
    if (!window) return null;
    // Both readouts come from the position rather than from a CSS clock, so
    // they survive a seek into the middle of the chapter: the bar shows what is
    // actually left, and pausing freezes it for free (time-pos simply stops).
    return {
      kind,
      from: here.index,
      start: here.time,
      end: ends,
      chapter,
      to: null,
      entry,
      ...window,
    };
  });
}

export const endOfFile = new EndOfFile();

let advanceTimer: ReturnType<typeof setTimeout> | undefined;
let secondsTimer: ReturnType<typeof setInterval> | undefined;
/// This end has been dealt with. `eof-reached` can surface more than once for
/// one ending — the property event and `resyncState` both write the mirror —
/// and a second pass would silently restart the countdown from five.
let endHandled = false;

/// Take the skip offer — from the button or from Enter, which is why it is a
/// function and not an inline handler.
///
/// The hint is read ONCE, into a local, before anything it depends on is
/// touched. A $derived is re-evaluated the moment it is read again rather than
/// at the end of the tick, so `skipUsed = hint.from` followed by `hint.chapter`
/// threw on that second read: the button vanished (its block had unmounted) and
/// nothing else happened at all.
export function takeSkip(by = 'by the viewer') {
  const hint = endOfFile.hint;
  if (!hint) return;
  say(hint, 'taken', `taken ${by} at ${playback.position.toFixed(1)}`);
  endOfFile.auto = null;
  endOfFile.skipUsed = hint.from;
  // Both halves follow the session by themselves: a chapter jump becomes a
  // remote seek and the next episode goes to the television rather than
  // starting here, without this having to know which.
  if (hint.chapter) jumpToChapter(hint.chapter);
  else if (hint.to !== null) seekToTime(hint.to);
  else if (hint.entry) openEntry(hint.entry);
}

/// Which offers take themselves: null for one that does, otherwise why not,
/// as the log says it. Credits roll on to what follows them when the queue
/// does at the end of a file (the same switch: "the next one starts by
/// itself"); an opening and a recap only with their own switch, off at first —
/// the opening of a season's first episode is often new, and a wrong guess at
/// the start of an episode costs more than one at its end. The rest (a preview,
/// a trailer, an ad) keeps its button.
function keepsItsButton(hint: SkipHint): string | null {
  if (endOfFile.autoRefused.includes(hint.from)) return 'stopped earlier in this file';
  // A guest of a room the host drives does not move the room. And not with a
  // cast session at all, preparing included: local playback runs on while the
  // television gets ready, and the next episode opened under it would go to
  // the television in the middle of its hand-over.
  if (playback.session) return 'a cast session';
  if (roomHolds()) return 'a room somebody else drives';
  if (hint.kind === 'credits') return playlist.autoAdvance ? null : 'the next file by itself is switched off';
  if (hint.kind === 'intro' || hint.kind === 'recap') return playlist.autoSkipIntro ? null : 'skipping the opening by itself is switched off';
  return 'this kind is never taken by itself';
}

/// Playback is in closing credits that would offer the next file, and there
/// is none: the one reason for no button that the log cannot show by a line
/// about a button.
function creditsWithoutNext(pos: number): boolean {
  const after = neighbour(1);
  if (after && after.path !== player.filePath && after.index !== player.playlistPos) return false;
  if (!player.hasChapters) {
    const found = creditsOf(player.filePath);
    return !!found && pos >= found.start && creditsReachEnd(found.end);
  }
  const here = chapterAt(pos);
  return !!here && skipKind(here) === 'credits' && !player.chapters[here.index + 1];
}

/// How playback got where it is, for the countdown's one question: did the
/// film play into the offer (`auto-skip.ts`). Null until a file's first report.
let travel: Travel | null = null;
/// mpv restarted playback (a file's start, the end of a seek): the next
/// position report is where it landed.
let landing = true;
/// When the last position report came, on the monotonic clock.
let reportedAt = 0;

/// From the page's `playback-restart` hook.
export function noteLanding() {
  landing = true;
}

/// The last position at which the credits had no next file to offer; null
/// when they had one, or playback was not in them.
let lackedNextAt: number | null = null;

/// The next file a running countdown leads to, as it was when it started;
/// null for one that stays in this file.
let countingFor: string | null = null;

/// What the log last said about the offer on screen, so a line is written when
/// the answer changes and not ten times a second.
let said = '';

/// One line about an offer, or about its leaving (`hint` null). `state` is
/// what the line is about, without the position: the same state at the next
/// report is not said again.
function say(hint: SkipHint | null, state: string, line: string) {
  const key = `${hint?.from ?? 'none'} ${state}`;
  if (key === said) return;
  said = key;
  if (hint) skipLog(`${hint.kind} ${hint.start.toFixed(1)}-${hint.end.toFixed(1)}${hint.entry ? ' then the next file' : ''}: ${line}`);
  else skipLog(line);
}

/// Run the skip button's countdown on a position report, and take the offer
/// when it runs out.
function driveAutoSkip(pos: number) {
  const now = performance.now();
  // The most that could have played since the last report: a report held up
  // by a busy interface is playback, not a seek.
  const played = player.paused || !travel ? 0 : ((now - reportedAt) / 1000) * Math.max(1, player.speed);
  travel = travelStep(travel, pos, played, landing);
  landing = false;
  reportedAt = now;
  // Credits that lead to the next file, and the file came while they played
  // (the folder gained it): the offer is first shown from here.
  if (creditsWithoutNext(pos)) lackedNextAt = pos;
  else if (lackedNextAt !== null) {
    if (pos >= lackedNextAt && neighbour(1)) endOfFile.nextLate = pos;
    lackedNextAt = null;
  }
  const hint = endOfFile.hint;
  if (!hint) {
    if (endOfFile.auto) {
      say(null, 'left', `the offer left at ${pos.toFixed(1)} with its countdown running`);
      endOfFile.auto = null;
    } else if (creditsWithoutNext(pos)) {
      say(null, 'no next', `credits reached at ${pos.toFixed(1)}: no button, the queue has no other file after this one`);
    } else {
      said = '';
    }
    return;
  }
  const kept = keepsItsButton(hint);
  const offer = kept ? null : { from: hint.from, start: hint.start, end: hint.end };
  // A countdown is for the file it named: when the queue puts another file
  // next while it runs (the folder gained one in between), it starts again,
  // so the viewer has the whole of it to refuse what will actually open.
  const next = hint.entry?.path ?? null;
  if (endOfFile.auto && next !== countingFor) endOfFile.auto = null;
  const before = endOfFile.auto;
  const step = autoStep(before, offer, pos, travel);
  if (step.auto && !before) countingFor = next;
  // Every report while it counts (it carries the last position, which tells
  // playback from a seek); nothing written while there is none.
  if (step.stopped) {
    refuseAutoSkip(`a seek to ${pos.toFixed(1)}`);
    return;
  }
  // Taken before the countdown is put away: a countdown that began late holds
  // its offer on screen (`offerWindow`), and the offer is what is taken.
  if (step.fire) {
    takeSkip('by itself');
    return;
  }
  if (step.auto || before) endOfFile.auto = step.auto;
  if (step.auto) {
    say(hint, 'counting', `shown, counting down from ${step.auto.start.toFixed(1)}`);
  } else if (kept) {
    say(hint, kept, `shown at ${pos.toFixed(1)}, a plain button: ${kept}`);
  } else if (step.why === 'sought') {
    say(hint, 'sought', `shown at ${pos.toFixed(1)}, a plain button: playback came here by a seek or a resumed position (landed at ${travel.landed.toFixed(1)})`);
  } else if (step.why === 'late') {
    say(hint, 'late', `shown at ${pos.toFixed(1)}, a plain button: too little of it is left`);
  }
}

/// Stop the countdown on the skip button and leave the button: "Watch
/// credits", or Escape. False when none was running, so Escape can go on to
/// what it otherwise does. `by` is what stopped it, for the log.
export function refuseAutoSkip(by = 'the button beside it'): boolean {
  const a = endOfFile.auto;
  if (!a) return false;
  if (!endOfFile.autoRefused.includes(a.from)) endOfFile.autoRefused = [...endOfFile.autoRefused, a.from];
  endOfFile.auto = null;
  const hint = endOfFile.hint;
  if (hint) say(hint, 'stopped', `countdown stopped by ${by}, a plain button for the rest of this file`);
  else skipLog(`countdown stopped by ${by}`);
  return true;
}

/// Something opened over the player (a sheet, a menu, the right-click menu,
/// the room's panel): the viewer has a hand on it, and a countdown left
/// running would act under it. Kept as a refusal of that offer, so a paused
/// film does not count down again from the same place once the menu closes.
export function dropAutoSkip() {
  refuseAutoSkip('a menu or a panel opening');
}

export function cancelAdvance() {
  clearTimeout(advanceTimer);
  clearInterval(secondsTimer);
  endOfFile.advancing = false;
}

/// Open what the end screen offers: its buttons, and Enter. Through the verb, as
/// the queue's rows are: a room and a television have their say.
export function openFromEnd(entry: PlaylistEntry) {
  cancelAdvance();
  openEntry(entry);
}

/// Put the end screen away and leave the last frame in view. A countdown would
/// take the frame away again in a few seconds, so it goes too.
export function dismissEnd() {
  cancelAdvance();
  endOfFile.dismissed = true;
}

/// The file ended. Decide between waiting and rolling on, and get the cards
/// something to show either way.
export function onReachedEnd() {
  if (endHandled) return;
  endHandled = true;
  const next = neighbour(1);
  const prev = neighbour(-1);
  // The last file of a folder still being filled (another program downloading
  // the season) may have a next one by now that the folder's periodic look has
  // not seen: look once more, and if it came, this end is handled again.
  if (!next) {
    const at = player.filePath;
    void growFolderQueue().then((added) => {
      if (added && endHandled && !endOfFile.advancing && !endOfFile.dismissed && player.eofReached && at && player.filePath && samePath(player.filePath, at)) {
        endHandled = false;
        onReachedEnd();
      }
    });
  }
  // Sequential, because a poster is a keyframe decode and two at once is the
  // greed already cured in the storyboard.
  void (async () => {
    if (next) await ensurePoster(next.path);
    if (prev) await ensurePoster(prev.path);
  })();
  if (!next || !playlist.autoAdvance || roomHolds()) return;
  endOfFile.advancing = true;
  endOfFile.seq++;
  clearTimeout(advanceTimer);
  clearInterval(secondsTimer);
  const endsAt = Date.now() + ADVANCE_MS;
  endOfFile.left = secondsLeft(endsAt, Date.now());
  secondsTimer = setInterval(() => (endOfFile.left = secondsLeft(endsAt, Date.now())), 250);
  advanceTimer = setTimeout(() => {
    clearInterval(secondsTimer);
    endOfFile.advancing = false;
    // Re-read rather than closing over `next`: the countdown outlives several
    // frames, and the queue can be edited from the panel while it runs.
    const target = neighbour(1);
    if (!target || roomHolds()) return;
    const from = player.filePath;
    openEntry(target);
    void announceNext(from, target.path, target.title);
  }, ADVANCE_MS);
}

/**
 * In a room, the queue moves on only for somebody who may move the room: the
 * next file they open is the room's (`shareWhatIsPlaying`), and everybody else
 * follows it there. Anybody else counting down would open a file of their own
 * — refused in a room only the host drives, and a film of their own beside the
 * room's in any other.
 */
function roomHolds(): boolean {
  return wire.shared && !wire.mayDrive;
}

/// How long the announcement waits for the next file to be on screen.
const ANNOUNCE_WAIT_MS = 8000;
const ANNOUNCE_POLL_MS = 100;

/**
 * Say which file the queue moved on to — once it is actually playing.
 *
 * Said out loud because the queue moving on by itself was otherwise visible
 * only as the title sliding: a viewer who did not know the folder was queued
 * saw the picture change for no reason they could find. And said *late*,
 * because at the moment of the switch nothing floating can be seen: the
 * curtain is down and the window may be reshaping, which hides every
 * `.afloat` surface (`chrome.unsteady`), the popup included — shown then, it
 * ran out its 1.2 s in the dark. So it waits for this file to be the one
 * playing, the curtain to be up and the window to be still, and for any popup
 * the new file raised itself (the resume note) to have gone. A viewer who
 * opens something else meanwhile gets no announcement for a file that is no
 * longer playing.
 */
async function announceNext(from: string | null, path: string, title: string) {
  const until = Date.now() + ANNOUNCE_WAIT_MS;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, ANNOUNCE_POLL_MS));
    const now = player.filePath;
    if (!now || !samePath(now, path)) {
      // Still the file that ended, or nothing yet: keep waiting. Anything
      // else is somewhere the viewer went instead.
      if (now && !(from && samePath(now, from))) return;
      continue;
    }
    if (curtain.on || chrome.unsteady || osd() !== null) continue;
    showOsd(t('osd.next_file', { title }));
    return;
  }
}

/// A new file, or a rewind out of the ending. Both mean the next end has not
/// been handled yet.
export function resetEnd() {
  endHandled = false;
  endOfFile.dismissed = false;
  cancelAdvance();
}

/// Chapter indices mean nothing across files — a stale one would silently
/// suppress the skip button in the new file.
export function resetSkipGuard() {
  endOfFile.skipUsed = -1;
  endOfFile.auto = null;
  endOfFile.autoRefused = [];
  endOfFile.nextLate = null;
  lackedNextAt = null;
  travel = null;
  landing = true;
  said = '';
}

/// Release the skip button's mute once the position has actually left the
/// chapter it was used on. Called from the `time-pos` handler rather than an
/// $effect for the usual reason: this must run on a position report, not
/// whenever one of the values it reads happens to change.
export function noteLocalPosition() {
  if (endOfFile.skipUsed !== -1 && !insideSkipped(player.timePos)) {
    endOfFile.skipUsed = -1;
  }
  driveAutoSkip(player.timePos);
  // Decode the next entry's poster shortly before it is needed: it is a
  // keyframe decode, and starting it when the end screen is already up means
  // the card appears empty and fills in afterwards. `ensurePoster` is a no-op
  // once cached, so calling it per report costs nothing.
  if (player.duration > 0 && player.duration - player.timePos < POSTER_LEAD) {
    const soon = neighbour(1);
    if (soon) void ensurePoster(soon.path);
  }
}

/**
 * The casting twin of `noteLocalPosition`'s first half.
 *
 * Its local counterpart cannot serve here: while casting, mpv is paused, so no
 * position report ever arrives and the guard would hold for the rest of the
 * session — one skip per episode, then nothing.
 *
 * Started from the page rather than left at this module's top level, for the
 * reason spelled out on `initChrome`: a `$effect` written at module scope
 * throws `effect_orphan` on import, and nothing in the toolchain notices.
 */
export function initEndScreen() {
  // The folder grew by a later look than the one the end asked for (that one
  // found the playlist unread, or ran before the file arrived): an end still
  // on screen without a next file is handled again, now that it has one.
  onFolderGrew(() => {
    if (endHandled && !endOfFile.advancing && !endOfFile.dismissed && player.eofReached && neighbour(1)) {
      endHandled = false;
      onReachedEnd();
    }
  });
  // A press anywhere else (the picture, the bar, a menu) is a hand on the
  // player: the countdown stops and the button stays. Capture, so a handler
  // that stops the event cannot keep it from here. Not on the skip row: its
  // two buttons answer by their click, and stopping on the press would shorten
  // the counting label under the pointer (the row is anchored on the right),
  // so a press on its left end would lose its click.
  $effect(() => {
    const press = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('.skiprow')) return;
      refuseAutoSkip('a press in the window');
    };
    // The wheel too: it is the volume and the scrub, a hand on the player
    // that sends no key and no press, and a scrub moves the position under
    // the countdown.
    const wheel = () => void refuseAutoSkip('the wheel');
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('wheel', wheel, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('wheel', wheel, true);
    };
  });
  // The offer went away, or a cast session began: the countdown goes at once,
  // not at the next position report, which a paused film never sends.
  $effect(() => {
    const a = endOfFile.auto;
    if (a && (endOfFile.hint?.from !== a.from || playback.session || roomHolds())) endOfFile.auto = null;
  });
  $effect(() => {
    // The early return is load-bearing rather than tidy: without it the effect
    // would read `playback.position` on the local path too, subscribe to
    // `time-pos` and duplicate `noteLocalPosition` ten times a second.
    if (!playback.remote) return;
    if (endOfFile.skipUsed !== -1 && !insideSkipped(playback.position)) {
      endOfFile.skipUsed = -1;
    }
  });
}
