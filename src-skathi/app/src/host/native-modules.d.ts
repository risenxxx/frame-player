declare module 'native:mpv' {
  export type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
  export function init(options: [string, Value][], observed: [string, string][]): void;
  export function command(name: string, args: Value[]): void;
  export function setProperty(name: string, value: Value): void;
  export function getProperty(name: string, format: string): Value;
  export function destroy(): void;
  export function takePendingFiles(): string[];
  export function takeFullscreenRequest(): boolean;
  export function openDialog(multiple: boolean, directory: boolean): Promise<string[]>;
  /** The player's small commands (src/commands.rs), under version 1's names in camelCase. */
  export function folderEntries(path: string): Promise<string[]>;
  export function releaseHash(path: string): Promise<{ hash: string; size: number }>;
  export function pathsExist(paths: string[]): Promise<boolean[]>;
  export function externalTrackDirs(path: string): Promise<{ subs: string[]; audio: string[] }>;
  export function userMpvConf(): { path: string; options: [string, string][] };
  export function mpvConfSet(key: string, value: string | null): void;
  export function thirdPartyNotices(): string;
  export function screenshotDir(): string;
  export function screenshotClipPath(): string;
  export function screenshotToClipboard(path: string): Promise<void>;
  export function trashFile(path: string): Promise<void>;
  export function primaryButtonDown(): boolean;
  /** macOS, FPUI_PTR_TEST=1: a pointer event fed in process (0 move, 1 press, 2 release, 3 drag, 4 leave); the cursor the window takes goes to stderr. */
  export function testPointer(kind: number, x: number, y: number, tag: string): void;
  export function doubleClickTime(): number;
  /** The system's accent colour, `#rrggbb`; null when the system does not say. From the first call on, `accent` reports its changes. */
  export function systemAccent(): string | null;
  /**
   * Whether the display the window is on can show HDR (Windows: HDR the display supports; macOS: EDR headroom the
   * screen can have) and whether it is on now (Windows HDR switched on; headroom above SDR now). Windows answers
   * from a task, macOS at once.
   */
  /** Null when the system does not say. */
  export function hdrStatus(): { supported: boolean; enabled: boolean } | null | Promise<{ supported: boolean; enabled: boolean } | null>;
  /**
   * What the driver of the adapter the picture is drawn on accepts: RTX Video Super Resolution, RTX Video HDR, Intel
   * Video Super Resolution (ROADMAP-v2 V2-28). Asked once. `apple`: VideoToolbox's super resolution, macOS only.
   */
  export function systemUpscalers(): { rtx: boolean; rtxHdr: boolean; intel: boolean; apple?: boolean; appleMax?: { w: number; h: number } | null } | null | Promise<{ rtx: boolean; rtxHdr: boolean; intel: boolean; apple?: boolean; appleMax?: { w: number; h: number } | null } | null>;
  /**
   * Whether the driver applies each now, from a test frame (Windows; absent elsewhere). Null: could not tell.
   * `rtxHdrPeak`: RTX Video HDR's peak in nits as the NVIDIA app has it set; null where none is written.
   */
  export const systemUpscalersActive: undefined | (() => { rtx: boolean | null; rtxHdr: boolean | null; rtxHdrPeak?: number | null } | null | Promise<{ rtx: boolean | null; rtxHdr: boolean | null; rtxHdrPeak?: number | null } | null>);
  export function debugLogState(): { verbose: boolean; since: number | null; from_env: boolean };
  export function debugLogSet(on: boolean): { verbose: boolean; since: number | null; from_env: boolean };
  /** logs.rs: mpv's `log-file` for this session (cache folder `logs/mpv.log`; last session's kept as `mpv.prev.log`). */
  export function mpvLogPath(): Promise<string>;
  /** logs.rs: the tail of the log file mpv was started with (ours, or a `log-file` of the viewer's mpv.conf), recorded by the host at mpv's start; null without one. */
  export function diagMpvTail(): Promise<{ source: 'player' | 'mpv.conf'; tail: string; total: number; shown: number } | null>;
  /** logs.rs: the tail of the host's own log (`frameplayer.log`), or no lines and why. */
  export function diagNativeTail(): Promise<{ lines: string[]; dropped: number; capture: string }>;
  /** logs.rs: the file "Open log folder" shows in its folder; null when there is none yet. */
  export function diagLogFile(): Promise<string | null>;
  /** logs.rs: whether this copy is installed (and portable), and the FFmpeg the previews decode with. */
  export function diagBuild(): { installed: boolean; portable?: boolean; ffmpeg: string };
  export function zoomPan(z: number, x: number, y: number): void;
  export function mpvShaderCacheDir(): string;
  /** Now Playing (now_playing.rs): handlers once, then the listing; commands arrive on `remote`. */
  export function nowPlayingStart(): void;
  export function nowPlayingSet(info: unknown): void;
  export function subtitleFontsDir(): string;
  export function subtitleFontsList(): Promise<unknown[]>;
  export function subtitleFontAdd(path: string): Promise<unknown>;
  export function subtitleFontRemove(name: string): void;
  export function hidden(): boolean;
  export function resourceDir(): string;
  /** The host's data directory: settings files, caches, screenshots. */
  export function dataDir(): string;
  /** Whether mpv draws into a native layer under the page (the page then asks for a transparent backdrop). */
  export function layerRoute(): boolean;
  /** FPUI_GLASS: `slang` when unset, `css`; `off` for none. */
  export function glass(): string;
  export function glassCycle(): string;
  export function glassDrive(): string;
  export function glassEnv(name: string): string;
  export function glassMs(): number;
  /** `FPUI_GLASS_LOG=1` or `FPUI_OSC_LOG=1`: log the control bar's hide and show (osc-log.svelte.ts). */
  export function oscLog(): boolean;
  /** A diagnostic line on the host's stderr, stamped with the host's clock. */
  export function oscLogLine(line: string): void;
  /** Windows: Skathi logs each draw of the page for the next `ms` (`[sk-present]`); macOS: nothing. */
  export function oscLogPresents(ms: number): void;
  /** Windows, FPUI_FS_ANIM (on by default since 2.0.0-beta.7; `0` turns it off): the fullscreen animation's length in ms, 0 when off (macOS has none). */
  export function fsAnimMs(): number;
  /** macOS only: the fullscreen state the page wants; the host applies it now or after the transition under way. */
  export function fsWant(on: boolean): void;
  export function fsAnimEnter(ms: number): boolean;
  export function fsAnimExit(ms: number): boolean;
  /** thumb_service.rs (src/thumbs.rs). The bytes are [f64 key LE][JPEG], as the player's raw Response. */
  export function thumbStart(path: string, duration: number): Promise<void>;
  export function thumbGet(path: string, pos: number, exact: boolean): Promise<Uint8Array>;
  export function setPrivatePaths(paths: string[], all: boolean): void;
  export function forgetThumbs(path: string): Promise<void>;
  export function forgetThumbsUnder(folder: string): Promise<number>;
  export function clearThumbCache(): Promise<void>;
  export function posterFrame(path: string, pos: number): Promise<Uint8Array>;
  export function posterFrameWide(path: string, pos: number, width: number): Promise<Uint8Array>;
  export function posterSaved(id: string, width: number): Promise<Uint8Array>;
  export function posterFramePath(): string;
  export function posterFromFrame(id: string, source: string): Promise<boolean>;
  export function posterFrameReady(): Promise<boolean>;
  export function sweepPosterFrames(): Promise<void>;
  export function discardPosterFrame(): void;
  export function forgetPoster(id: string): void;
  export function purgeLinkPosters(): Promise<number>;
  export function prunePosters(keep: string[]): Promise<number>;
  export function cropDetect(path: string, positions: number[] | null): Promise<{ x: number; y: number; w: number; h: number } | null>;
  export function containerTitles(paths: string[]): Promise<(string | null)[]>;
  /** audio_meta.rs: an audio file's cover, empty when it has none; `[disc, track]` and seconds per file, `null` where unknown. */
  export function coverArt(path: string): Promise<Uint8Array>;
  export function audioTrackNumbers(paths: string[]): Promise<([number, number] | null)[]>;
  export function audioDurations(paths: string[]): Promise<(number | null)[]>;
  /** A series' opening, by its sound shared with `neighbour` (another episode); both whole files on disk. */
  /** An episode's closing credits, by their song shared with a neighbour and by a run of black at its end with its subtitles' timing; whole files on disk. */
  export function creditsFind(path: string, subtitles: string[], neighbours: string[]): Promise<{ start: number; end: number } | null>;
  export function introFind(path: string, neighbour: string): Promise<{ start: number; end: number } | null>;
  /** The keyframe groups around `pos`, in seconds of the file, and physical memory in bytes (0: unknown). A whole file only. */
  export function frameStepProbe(path: string, pos: number): Promise<{ start: number; next: number | null; prev: number | null; longest: number; ram: number }>;
  export function on(event: 'event', handler: (event: { event: string } & Record<string, Value>) => void): () => void;
  /** A Now Playing command (pause, play, toggle, next, previous, seek with `position`). */
  export function on(event: 'remote', handler: (command: { command: string; position?: number }) => void): () => void;
  /** Windows: subtitles or the OSD reach above the overlay band, so the overlay takes the whole video. */
  export function on(event: 'overlay', handler: (payload: { full?: boolean }) => void): () => void;
  /** macOS: the green button or AppKit's menu asked for fullscreen in or out. */
  export function on(event: 'fullscreen', handler: (payload: unknown) => void): () => void;
  /** macOS: an item of the app's menu the host added (`settings`). */
  export function on(event: 'menu', handler: (payload: { id?: string }) => void): () => void;
  /** macOS, fullscreen without a Space: the title bar came to the top edge (`on`) or went. */
  export function on(event: 'topbar', handler: (payload: { on?: boolean }) => void): () => void;
  /** macOS: a live resize by the pointer began (`on`) or ended. */
  export function on(event: 'resizing', handler: (payload: { on?: boolean }) => void): () => void;
  /** macOS: files arrived from the system while running; `takePendingFiles` has them. */
  export function on(event: 'open', handler: (payload: unknown) => void): () => void;
  /** macOS: a link to the player (`frameplayer2://`) arrived while running; `takePendingLinks` has it. */
  export function on(event: 'link', handler: (payload: unknown) => void): () => void;
  /** The system's accent colour changed. */
  export function on(event: 'accent', handler: (payload: { color?: string }) => void): () => void;
  /** macOS, FPUI_OVL_BAND=auto: the fraction of the height the overlay band should take. */
  export function on(event: 'band', handler: (band: { f?: number }) => void): () => void;
  /** A render call has run past 300 ms (`since`, ms since the epoch), or it has returned (`done`). */
  /** The answer to `previewFrame` number `id`: the frame's time, or why there is none. */
  export function on(event: 'preview', handler: (answer: { id: number; ok: boolean; value?: number; error?: string }) => void): () => void;
  export function on(event: 'render-busy', handler: (payload: { since?: number; done?: boolean }) => void): () => void;
}

/**
 * Casting (src/cast_module.rs): Google Cast and DLNA. A function whose first argument is `job`
 * starts work and returns at once; its answer is the `done` event with that number.
 */
declare module 'native:cast' {
  interface Status {
    state: string;
    error: string | null;
    time: number;
    duration: number;
    volume: number;
    muted: boolean;
    volume_known: boolean;
    volume_fixed: boolean;
    fetches: number;
    device: string | null;
  }
  interface Track {
    file: string | null;
    index: number;
    lang: string | null;
    title: string | null;
    transcode?: boolean;
    channels?: number;
  }
  export function castDiscoverStart(hints: string[]): void;
  export function castDiscoverStop(): void;
  export function castDevices(): unknown[];
  export function dlnaDiscoverStart(hints: string[]): void;
  export function dlnaDiscoverStop(): void;
  export function dlnaDevices(): unknown[];
  /** The televisions' names an issue report must not carry. */
  export function castSecrets(): { kind: 'device'; value: string }[];

  export function castConnect(device: { id: string; name: string; model: string; ip: string; port: number; video?: boolean | null }): void;
  export function castLoad(job: number, path: string, position: number, title: string | null, hidden: boolean, hls: string | null): void;
  export function castLoadUrl(url: string, name: string, position: number, title: string | null): void;
  /** A torrent still downloading served to the television; answers its URL. */
  export function castServeTorrent(job: number, infoHash: string, index: number, name: string, deviceIp: string, hidden: boolean): void;
  export function castControl(action: string, value: number | null): void;
  export function castStatus(): Status;
  /** Ends the session and the LAN server: where the television was. */
  export function castDisconnect(): number;

  export function dlnaConnect(device: { id: string; name: string; model: string; ip: string; location: string; control_url: string; rendering_url: string | null; mimes: string[] }): void;
  /** Answers the MIME type the file was sent as. */
  export function dlnaLoad(job: number, path: string, position: number, title: string | null, hidden: boolean, subtitle: string | null): void;
  export function dlnaLoadUrl(
    job: number,
    args: { url: string; mime: string; size: number | null; duration: number; position: number; title: string | null; subtitle: string | null },
  ): void;
  export function dlnaControl(job: number, action: string, value: number | null): void;
  export function dlnaStatus(): Status;
  /** Answers the position. */
  export function dlnaDisconnect(job: number): void;

  /** Answers the lines of the check: `{id, state, detail}[]`. */
  export function castDiagnose(job: number, ip: string, castPort: number | null, dlnaLocation: string | null): void;

  export function castPrepareCached(path: string, audioIndex: number, transcodeAudio: boolean): Promise<string | null>;
  /** Answers the prepared copy's path. */
  export function castPrepare(
    job: number,
    args: { path: string; audio_index: number; transcode_audio: boolean; channels: number; hevc_tag: boolean; duration: number; cap_bytes: number },
  ): void;
  /** Answers the copy's path, or null for a probe that found none. */
  export function castPrepareTracks(
    job: number,
    args: { path: string; audio: Track[]; subs: Track[]; hevc_tag: boolean; duration: number; cap_bytes: number; probe: boolean },
  ): void;
  /** Answers the playlist's path. */
  export function castHlsPrepare(
    job: number,
    args: { path: string; audio_index: number; transcode_audio: boolean; channels: number; fmp4: boolean; duration: number },
  ): void;
  /** Answers the hardware H.264 encoder's name, or null. */
  export function castConvertEncoder(job: number): void;
  /** `target`: `hls` (Cast) or `ts` (DLNA). Answers the conversion once a television can be given it. */
  export function castConvertStart(job: number, args: { path: string; target: 'hls' | 'ts'; position: number; audio_index: number }): void;
  export function castConvertStatus(): { info: unknown; speed: number; running: boolean } | null;
  export function castConvertStop(): Promise<void>;
  export function castLoadConverted(job: number, position: number, title: string | null, hidden: boolean): void;
  /** Answers the MIME type the stream was sent as. */
  export function dlnaLoadConverted(job: number, title: string | null, hidden: boolean): void;
  export function castPrepareCancel(): Promise<void>;
  export function castForgetPrepared(path: string): Promise<void>;
  export function castCacheSize(): Promise<number>;
  export function castClearCache(): Promise<number>;

  // AirPlay (macOS; on Windows each answers as version 1's command does there).
  export function airplayDetect(job: number, on: boolean): void;
  /** Answers a boolean. */
  export function airplayRoutes(job: number): void;
  export function airplayOpen(job: number, path: string, position: number, hidden: boolean, anchor: { x: number; y: number; w: number; h: number } | null): void;
  export function airplayReplace(job: number, path: string, position: number, hidden: boolean, fresh: boolean): void;
  /** Answers `Status` with `peer` and `model`. */
  export function airplayStatus(job: number): void;
  export function airplayControl(job: number, action: string, value: number | null): void;
  export function airplaySelect(job: number, audio: number, sub: number): void;
  /** Answers the position. */
  export function airplayDisconnect(job: number): void;
  /** `plan`: `HlsPlan` of airplay_hls.rs, in the page's spelling. Answers the session directory. */
  export function airplayHlsPrepare(
    job: number,
    path: string,
    plan: { audio: Track[]; subs: Track[]; hevcTag: boolean; width: number; height: number; frameRate: number; range: string | null; hidden: boolean },
    duration: number,
  ): void;
  /** The picker placed at the anchor without a player or a press: what it is there. */
  export function airplayProbe(job: number, anchor: { x: number; y: number; w: number; h: number }): void;

  /** The answer of a call that took a `job` number. */
  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
  /** How far the running prepare has got, 0..1. */
  export function on(event: 'prepare', handler: (fraction: number) => void): () => void;
}

declare module 'native:torrents' {
  /** Every call takes a `job` number and returns at once; its answer is the `done` event (torrent_module.rs). */
  type Job = number;
  /** `prefs`: `SessionPrefs` (torrent/session.rs). Answers `TorrentInfo`. */
  export function torrentAdd(job: Job, source: string, prefs: unknown): void;
  export function torrentStatus(job: Job, infoHash: string, index: number): void;
  /** Answers `[start, end][]`, fractions of the file that are on disk. */
  export function torrentBuffered(job: Job, infoHash: string, index: number): void;
  export function torrentLocalPath(job: Job, infoHash: string, index: number): void;
  export function torrentFolder(job: Job, infoHash: string): void;
  export function torrentOfflineFile(job: Job, infoHash: string, index: number): void;
  export function torrentPrefetch(job: Job, infoHash: string, index: number): void;
  /** Answers `Tracks` (torrent/tracks.rs) for the file at `url`, one of the player's own stream URLs. */
  export function torrentProbe(job: Job, url: string): void;
  export function torrentRelease(job: Job, infoHash: string): void;
  export function torrentKeep(infoHashes: string[], playing: string, file: number): void;
  export function torrentRelocate(job: Job, oldHash: string, newHash: string): void;
  export function torrentList(job: Job): void;
  export function torrentForget(job: Job, path: string): void;
  export function torrentForgetFiles(job: Job, path: string, names: string[]): void;
  export function torrentClearCache(job: Job): void;
  /** Answers `[path, isDefault]`. */
  export function torrentDir(job: Job): void;
  export function torrentSetDir(job: Job, path: string | null): void;
  /** Each answers whether a live session had to be torn down. */
  export function torrentSetSeeding(job: Job, seeding: boolean): void;
  export function torrentSetPortForward(job: Job, on: boolean): void;
  export function torrentSetProxy(job: Job, url: string): void;
  export function torrentSetEncryption(job: Job, mode: string): void;
  export function torrentSetRoute(job: Job, route: unknown): void;
  export function torrentPortStatus(job: Job, on: boolean): void;
  export function netInterfaces(job: Job): void;
  export function feedRead(job: Job, url: string, proxy: string): void;
  export function feedTorrent(job: Job, url: string, proxy: string): void;

  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
}

declare module 'native:catalog' {
  /** Every call takes a `job` number and returns at once; its answer is the `done` event (catalog_module.rs). */
  type Job = number;
  type ReleaseQuery = { base: string; key: string; title: string; originalTitle: string | null; year: number | null; season: number | null };
  /** Answers `{indexer, disabled, notice}`, empty on any failure. */
  export function catalogConfig(job: Job, url: string): void;
  /** Answers whether the metadata proxy's `/health` answered. */
  export function catalogReady(job: Job, proxy: string): void;
  export function catalogTrending(job: Job, proxy: string, locale: string): void;
  export function catalogSearch(job: Job, proxy: string, query: string, locale: string): void;
  /** `kind`: `movie` or `tv`; `id`: TMDB's. */
  export function catalogDetails(job: Job, proxy: string, kind: string, id: number, locale: string): void;
  /** A report or a request, as JSON, to the player's own intake (feedback.rs); answers `{id}`. */
  export function feedbackSend(job: Job, body: string): void;
  export function catalogReleases(job: Job, query: ReleaseQuery): void;
  /** Answers a newer release of the one on disk, or null. */
  export function catalogFindUpdate(job: Job, query: ReleaseQuery, known: { url: string | null; hash: string; name: string | null; quality: number | null }): void;
  /** Answers `{magnet, info_hash, name}`: the redirect's magnet, or the `.torrent`'s hash and name (cached). */
  export function catalogTorrent(job: Job, url: string): void;
  /** The announcement feed's verified copy on disk, no request: `{serial, base, entries, devOrigin, refused}` (announce.rs). */
  export function announceCached(job: Job, version: string): void;
  /** The announcement feed read from the host, verified and kept: the same answer. */
  export function announceFetch(job: Job, version: string): void;
  /** An announcement's image, poster or subtitle file, allowed hosts only, checked against `sha256`: base64 of the bytes. */
  export function announceMedia(job: Job, url: string, sha256: string | null): void;

  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
}

declare module 'native:subtitles' {
  /** Every call but `subsDeleteFile` takes a `job` number and returns at once; its answer is the `done` event (subtitles_module.rs). */
  type Job = number;
  /** The account as known here: `{signed_in, username, remembered_password, allowed_downloads, remaining_downloads, level, keychain_failed}`; with `refresh`, the live allowance. */
  export function subsAccount(job: Job, refresh: boolean): void;
  /** Answers the account, as `subsAccount` does. */
  export function subsLogin(job: Job, username: string, password: string, rememberPassword: boolean): void;
  /** Answers the signed-out account. */
  export function subsLogout(job: Job): void;
  /** Answers `{items, match_kind, hash_tried, hash_blocked, total}`. */
  export function subsSearch(
    job: Job,
    query: { path: string | null; query: string | null; languages: string; season: number | null; episode: number | null },
  ): void;
  /** Answers `{path, remaining, reset, sha256}`: where the file landed, the day's allowance, and the file's SHA-256. */
  export function subsDownload(job: Job, fileId: number, videoPath: string | null, language: string): void;
  /** Deletes a subtitle file this player downloaded if its content is still `sha256`; refuses any other kind of file, and one that changed with `changed`. */
  export function subsDeleteFile(path: string, sha256: string): Promise<void>;

  /** A failure: the API's words in `error`, `kind` `quota` for a spent daily allowance (else `other`), `reset` when it renews. */
  export function on(
    event: 'done',
    handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string; kind?: string; reset?: string | null }) => void,
  ): () => void;
}

declare module 'native:importv1' {
  /** A copy of version 1 found on this computer (import_v1.rs). */
  interface Source {
    /** What the other calls name it by. */
    id: string;
    kind: 'installed' | 'portable';
    /** Where it keeps its data: shown for a portable copy. */
    folder: string;
    /** Version 1 has its store open: nothing is read until it quits. */
    running: boolean;
  }
  /** The copies found. A store is not read for this, so one may still hold nothing. */
  export function importFind(): Promise<Source[]>;
  /** A portable copy at a folder the viewer chose (its own folder or its `.data`), or null. */
  export function importAt(folder: string): Promise<Source | null>;
  /**
   * Version 1's stored `frameplayer.*` entries, read from a copy of its store, and what its files hold: how many
   * subtitle fonts (and their size), how many options of its mpv.conf this player does not set, whether its own
   * OpenSubtitles key would come over. Refused with `running` while version 1 has the store open.
   */
  export function importRead(id: string): Promise<{
    entries: [string, string][];
    files: { fonts: number; fontBytes: number; options: number; apiKey: boolean };
  }>;
  /** Copies the files asked for; answers how many of each came over. */
  export function importFiles(id: string, fonts: boolean, options: boolean, apiKey: boolean): Promise<{ fonts: number; options: number; apiKey: boolean; failed: number }>;
}

declare module 'native:ytdlp' {
  /** Where yt-dlp is and whether it is the player's own copy; `version` is always null (reading it means running it). */
  export function ytdlpStatus(): Promise<{ path: string | null; managed: boolean; version: string | null }>;
  /** Downloads the player's own copy; the `done` event answers the version it says it is. */
  export function ytdlpInstall(job: number): void;
  /** Updates the player's own copy with yt-dlp's updater; the `done` event answers the version after it. */
  export function ytdlpUpdate(job: number): void;

  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
  /** The download's whole percent. */
  export function on(event: 'progress', handler: (percent: number) => void): () => void;
}

/** Build-time switch (vite.config.ts `define`): `always` opens onboarding at every start without a file. */
declare const __FP_ONBOARDING__: string;
