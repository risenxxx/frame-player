// What version 2's host does not do yet, in one table. The page still carries the code of every
// feature here (it began as a copy of version 1's page); each of that code's calls into the host is
// a typed function in this folder that names its feature and answers through `notYet`. Porting a
// feature means replacing those functions' bodies and taking its row out; nothing else answers for
// a missing feature, so this file is the list of what is missing.
import { count } from './calls';

/**
 * - `missing`: version 1 has it, version 2's host does not yet.
 * - `partial`: some of it is ported; the row says which part.
 * - `never`: a mechanism of version 1's window or runtime that version 2 has no use for. The
 *   page's calls stay until the code around them is taken out.
 */
export type Status = 'missing' | 'partial' | 'never';

export const FEATURES = {
  torrents: { status: 'missing', what: 'the torrent session: adding, streaming, the files on disk, the swarm preferences' },
  feeds: { status: 'missing', what: 'release feeds (RSS) and the torrents they link to' },
  catalog: { status: 'missing', what: 'the catalog: the metadata proxy, search, releases from the indexer' },
  casting: { status: 'partial', what: 'Google Cast and DLNA are ported (`native:cast`): the device lists, the session, the LAN server, preparing a file, the cache, the device check. Casting a torrent that is still downloading is not: there is no torrent session to read it through' },
  importV1: { status: 'missing', what: "version 1's data found on this computer and copied over (onboarding's import step)" },
  updater: { status: 'missing', what: "version 1's update check, download and restart (the host has its own Velopack check behind `FPUI_UPDATE_FEED`, without the page)" },
  frameStep: { status: 'missing', what: 'the frame-step engine (the FFmpeg sidecar) and its GOP probe' },
  subtitleSearch: { status: 'missing', what: 'OpenSubtitles: the account, the search, downloads' },
  shellHandler: { status: 'partial', what: "a portable copy's switch for registering the player for file types and links, and asking whether it is registered. An installed copy's file types are registered by the host (Windows: the installer's hooks; macOS: the bundle's Info.plist), and the default-app calls are `host/default-apps.ts`" },
  portable: { status: 'missing', what: 'a portable copy and its state' },
  hdrStatus: { status: 'missing', what: "whether the display is in HDR (Windows' prompt in the settings)" },
  audioOutput: { status: 'missing', what: 'the default audio device and its changes' },
  audioFiles: { status: 'missing', what: 'durations and track numbers of the audio files beside the one opened (the music queue)' },
  coverArt: { status: 'missing', what: 'the cover of an audio file' },
  webTitles: { status: 'missing', what: 'the title of a web video, for the history' },
  ytdlp: { status: 'missing', what: 'yt-dlp: whether it is there, installing and updating it, the progress of that' },
  deepLinks: { status: 'missing', what: 'the `frameplayer://` scheme: registering it, links that arrive while running, the link the process was started with' },
  appMenu: { status: 'partial', what: "the macOS menu: its fullscreen item and the Settings item the host adds (in the page's language) reach the page; the rest of its language, its check marks and every other item's action do not" },
  scrollPhase: { status: 'missing', what: 'whether fingers are on the trackpad during a scroll (macOS)' },
  report: { status: 'partial', what: "the issue report: the system and the names to take out are ported; the host's own log, mpv's, how this copy was installed and saving the report to a file are not" },
  saveDialog: { status: 'missing', what: 'the save panel' },
  taskbarProgress: { status: 'missing', what: 'playback progress on the taskbar button and the Dock icon (Skathi has `appWindow.setProgressBar` since the pin 1b22a3a3; this host is built without its `badge` feature)' },
  mpvLogFile: { status: 'missing', what: "a file for mpv's own log while the verbose log is on" },
  libmpvLoadError: { status: 'never', what: 'why libmpv failed to load: the host loads it before the page exists and does not start without it' },
  nativeVideoWindow: { status: 'never', what: "version 1's native video window under the web view: its handle (`wid`) and its fade. mpv draws into the page here, and the page's curtain draws the dark" },
  fullscreenMask: { status: 'never', what: "version 1's native mask over a fullscreen transition (macOS). The host's own transition needs none" },
  veilWindow: { status: 'never', what: "version 1's second, black window that covers a fullscreen switch on Windows. There is one window here" },
} as const satisfies Record<string, { status: Status; what: string }>;

export type Feature = keyof typeof FEATURES;

class Refusal {
  constructor(readonly message: string) {}
}
/** A refusal as `notYet`'s answer: the call is rejected with this message instead of answered. */
export const refuse = (message: string) => new Refusal(message);

/**
 * The answer of a call into a feature that is not ported: the neutral value the page has always
 * been given for it (nothing found, nothing done), or a refusal. `R` is the type the page's code
 * was written against, and it stays with that code: the host has no answer of that type until the
 * feature is ported, which is why a function that ends here is generic in its result.
 */
export function notYet<R>(feature: Feature, id: string, neutral: unknown = null): Promise<R> {
  void feature;
  count(id);
  return neutral instanceof Refusal ? Promise.reject(neutral.message) : Promise.resolve(neutral as R);
}

/** A subscription to something an unported feature would report: nothing ever arrives. */
export function neverReports(feature: Feature): () => void {
  void feature;
  return () => {};
}
