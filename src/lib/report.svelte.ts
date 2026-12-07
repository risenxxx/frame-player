/**
 * The issue report: everything a bug report needs, gathered by one button,
 * shown whole, and only then copied, saved or attached.
 *
 * **The ninth privacy enforcement point** (docs/rules/sources-and-privacy.md).
 * Every other one guards a path by which something about a file leaves the
 * machine; this one guards a text that is *made* to leave it, onto a public
 * tracker. Two rules make it safe, and both are structural rather than a
 * matter of care: the redaction (`redact.ts`) runs over the **assembled**
 * text, so no source of lines can reach the report around it; and nothing
 * leaves on its own — the dialog shows the very string that copy, save and
 * the issue link act on, and the issue link carries the version and the OS,
 * never the report.
 *
 * Also the verbose log's switch. It lives with the report because that is the
 * sequence it serves — turn it on, reproduce, collect — and it is not
 * remembered: the native flag is a process global, so a restart turns it off,
 * and the frontend asks for it again on start (`FP_CAST_DEBUG` may have turned
 * it on before the window existed).
 */

import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { getProperty } from 'tauri-plugin-libmpv-api';

import { output } from './audio-output.svelte';
import { cast, lastCastSession } from './cast.svelte';
import { consoleLines, setVerboseConsole } from './console-log';
import { extensionOf, formatTime } from './format';
import { locale, t } from './i18n.svelte';
import { REPO_URL } from './links';
import { isNetworkSource, player, userConfOptionNames } from './player.svelte';
import { playlist } from './playlist.svelte';
import { redact, type Literal, type LiteralKind } from './redact';
import { assemble, redactedLine, settingsLines, utc, type ReportParts } from './report-text';
import { isLocalFile, parseTorrentUrl } from './source';
import { sync } from './sync/apply.svelte';
import type { ReadyReason } from './sync/protocol';
import { displayName as roomName, wire } from './sync/wire.svelte';
import { torrent } from './torrent.svelte';
import { fmtSize, fmtSpeed } from './units';

interface LogState {
  verbose: boolean;
  since: number | null;
  from_env: boolean;
}

interface Collected {
  native: string[];
  native_dropped: number;
  capture: string;
  mpv_log: { source: 'player' | 'mpv.conf'; tail: string; total: number; shown: number } | null;
  os: string;
  arch: string;
  translated: boolean;
  portable: boolean;
  installed: boolean;
  ffmpeg: string;
  secrets: Array<{ kind: LiteralKind; value: string }>;
  state: LogState;
}

class DebugLog {
  on = $state(false);
  /// When it was turned on, ms since the epoch.
  since = $state<number | null>(null);
  /// Turned on by `FP_CAST_DEBUG` rather than by the switch.
  fromEnv = $state(false);
}

export const debugLog = new DebugLog();

function applyState(s: LogState) {
  debugLog.on = s.verbose;
  debugLog.since = s.since;
  debugLog.fromEnv = s.from_env;
  setVerboseConsole(s.verbose);
}

/// Read the native flag once at start: the environment may have set it.
export async function syncDebugLog() {
  try {
    applyState(await invoke<LogState>('debug_log_state'));
  } catch (e) {
    console.warn('debug_log_state failed:', e);
  }
}

export async function setDebugLog(on: boolean) {
  try {
    applyState(await invoke<LogState>('debug_log_set', { on }));
    console.info(`[logs] verbose log ${on ? 'on' : 'off'}`);
  } catch (e) {
    console.warn('debug_log_set failed:', e);
  }
}

/// The report preferences worth seeing. Not the history stores — those are a
/// record of what was watched, and their size says nothing about a bug — nor
/// the per-device or per-file ones, which are keyed by names and paths.
const SETTINGS_STORES = [
  'locale',
  'window',
  'playlist',
  'seek',
  'thumbs',
  'frameStep',
  'loop',
  'normalise',
  'sdrcolor',
  'volume',
  'torrent',
  'castMode',
  'castCacheCap',
  'catalog',
  'tmdb',
  'indexer',
  'indexerApiKey',
  'relay',
  'handler',
  'history',
  'keys',
];

function storedSettings(): string[] {
  return settingsLines(
    SETTINGS_STORES.map((name) => {
      try {
        return [name, localStorage.getItem(`frameplayer.${name}`)] as [string, string | null];
      } catch {
        return [name, null] as [string, string | null];
      }
    }),
  );
}

async function prop(name: string): Promise<string | null> {
  try {
    const v = await getProperty(name, 'string');
    return typeof v === 'string' && v !== '' ? v : null;
  } catch {
    return null;
  }
}

/// What the source *is*, never which one: the redaction would take the path
/// out anyway, but the kind is the half a bug needs.
function sourceKind(path: string | null): string {
  if (!path) return 'nothing open';
  const ext = extensionOf(path.split(/[?#]/)[0]);
  const dotted = ext ? ` (.${ext})` : '';
  if (parseTorrentUrl(path)) return `torrent${dotted}`;
  if (isLocalFile(path)) return `local file${dotted}`;
  if (isNetworkSource(path)) return `network stream (${path.split(':')[0]})`;
  return 'other';
}

async function playbackRows(): Promise<Array<[string, string]>> {
  const rows: Array<[string, string]> = [['Source', sourceKind(player.filePath)]];
  if (!player.filePath) return rows;
  const [format, codec, pix, gamma, prim, fps, w, h, audio, hwdec] = await Promise.all([
    prop('file-format'),
    prop('video-format'),
    prop('video-params/pixelformat'),
    prop('video-params/gamma'),
    prop('video-params/primaries'),
    prop('container-fps'),
    prop('width'),
    prop('height'),
    prop('audio-codec-name'),
    prop('hwdec-current'),
  ]);
  if (format) rows.push(['Container', format]);
  if (codec) {
    const size = w && h ? ` ${w}x${h}` : '';
    const color = [pix, gamma, prim].filter(Boolean).join(', ');
    const rate = fps ? `, ${Number(fps).toFixed(3)} fps` : '';
    rows.push(['Video', `${codec}${size}${color ? ` (${color})` : ''}${rate}`]);
  }
  if (audio) rows.push(['Audio', audio]);
  rows.push(['Decoding', hwdec && hwdec !== 'no' ? `hardware (${hwdec})` : 'software']);
  rows.push([
    'Position',
    `${player.paused ? 'paused' : 'playing'} at ${formatTime(player.timePos)} of ${formatTime(player.duration)}` +
      `, speed ${player.speed}, queue ${player.playlistCount}`,
  ]);
  return rows;
}

/// The swarm, in numbers: what "the torrent does not play" needs first, and
/// nothing a peer could be found by — no addresses, no tracker, no name.
function torrentRows(): Array<[string, string]> | null {
  const s = torrent.status;
  if (!s && !torrent.resolving) return null;
  const rows: Array<[string, string]> = [];
  if (torrent.resolving) {
    rows.push(['Resolving', `for ${Math.round((Date.now() - torrent.resolvingSince) / 1000)} s`]);
  }
  if (s) {
    rows.push(['State', `${s.state}${s.error ? ` (${s.error})` : ''}`]);
    rows.push(['Peers', `${s.peers} connected, ${s.peers_seen} seen`]);
    rows.push(['Rate', `${fmtSpeed(s.down_bps)} down, ${fmtSpeed(s.up_bps)} up`]);
    rows.push(['File', `${fmtSize(s.file_done)} of ${fmtSize(s.file_size)}`]);
    if (torrent.peerlessSince) {
      rows.push(['No peers for', `${Math.round((Date.now() - torrent.peerlessSince) / 1000)} s`]);
    }
  }
  return rows;
}

const KNOWN_REASONS: ReadonlySet<string> = new Set<ReadyReason>([
  'opening',
  'resolving',
  'buffering',
  'no-peers',
  'no-connect',
  'slow',
  'failed',
  'unopenable',
  'elsewhere',
]);

/// The room, by state and by reason — never by name or code: the code is the
/// room's only secret and the names are other people's.
function roomRows(): Array<[string, string]> | null {
  if (wire.phase === 'off') return null;
  const role = wire.isHost ? 'host' : 'guest';
  const rules = [
    wire.hostOnly ? 'host only' : 'anyone controls',
    `audio ${wire.shareAudio ? 'shared' : 'personal'}`,
    `subtitles ${wire.shareSubs ? 'shared' : 'personal'}`,
  ].join(', ');
  // What other members sent is printed only when it is one of the words this
  // build knows, or a plain version string — never free text from somebody
  // else's player.
  const reasonOf = (id: string) => {
    const m = wire.members.find((x) => x.id === id);
    const who = id === wire.me ? 'you' : 'member';
    const reason = m?.reason ?? '';
    return `${who}: ${!reason ? 'no reason' : KNOWN_REASONS.has(reason) ? reason : 'other'}`;
  };
  const appOf = (app?: string) => (!app ? 'unknown' : /^[a-z0-9]{1,8}(\/[0-9][0-9A-Za-z.+-]{0,23})?$/.test(app) ? app : 'other');
  const content = wire.timeline.content;
  const rows: Array<[string, string]> = [
    ['Connection', wire.phase],
    ['Role', `${role} of ${wire.members.length}; ${rules}`],
    ['Room film', content ? content.kind : 'nothing'],
    [
      'This player',
      [
        `match ${sync.match}`,
        sync.opening ? 'opening' : '',
        sync.awaitingStart ? 'loaded, not started' : '',
        sync.failed ? `failed${sync.failedReason ? ` (${sync.failedReason})` : ''}` : '',
        wire.elsewhere ? 'on another film' : '',
        sync.unopenable ? 'cannot open the room film' : '',
      ]
        .filter(Boolean)
        .join(', ') || 'on the room film',
    ],
    ['Waiting for', wire.waiting.length ? wire.waiting.map(reasonOf).join('; ') : 'nobody'],
    ['Playing without', wire.late.length ? wire.late.map((m) => reasonOf(m.id)).join('; ') : 'nobody'],
    ['Players', wire.members.map((m) => appOf(m.app)).join(', ')],
    ['Relay offers', wire.relayCaps.length ? wire.relayCaps.join(', ') : 'nothing beyond version 1'],
  ];
  if (Number.isFinite(wire.uncertainty)) rows.push(['Clock', `±${Math.round(wire.uncertainty)} ms`]);
  if (wire.link) rows.push(['Link', wire.link]);
  return rows;
}

function castingRows(): Array<[string, string]> | null {
  const r = lastCastSession();
  if (!r) return null;
  const rows: Array<[string, string]> = [
    ['Transport', r.transport === 'cast' ? 'Google Cast' : r.transport === 'dlna' ? 'DLNA' : 'AirPlay'],
    ['Model', r.model || 'not announced'],
  ];
  if (r.capabilities) rows.push(['Capabilities', r.capabilities]);
  if (r.container) rows.push(['Container', `${r.container}${r.verdict ? ` → ${r.verdict}` : ''}`]);
  rows.push(['Last state', `${r.state}${r.error ? ` (${r.error})` : ''}, ${r.fetches} fetches by the device`]);
  rows.push(['Started', utc(new Date(r.startedAt))]);
  rows.push(['Ended', r.endedAt ? `${utc(new Date(r.endedAt))}${r.ending ? ` — "${r.ending}"` : ''}` : 'still running']);
  return rows;
}

/// Everything the player knows that a report must not name. Names are not
/// shapes (see redact.ts), so they are collected here from wherever the player
/// holds them; a name that is also a model is left alone — the model is the
/// part the rules say to keep, and a Chromecast left under its factory name is
/// named after it.
function literals(collected: Collected): Literal[] {
  const out: Literal[] = [...collected.secrets];
  const add = (kind: LiteralKind, value: string | null | undefined) => {
    if (value) out.push({ kind, value });
  };
  add('file', player.filePath);
  add('title', player.mediaTitle);
  add('file', player.filename);
  for (const e of playlist.entries) {
    add('file', e.path);
    add('title', e.title);
  }
  add('device', cast.deviceName);
  for (const d of cast.devices) add('device', d.name);
  for (const d of cast.dlnaDevices) add('device', d.name);
  try {
    const profiles = JSON.parse(localStorage.getItem('frameplayer.tv-devices') ?? '{}') as Record<
      string,
      { name?: string }
    >;
    for (const p of Object.values(profiles)) add('device', p.name);
  } catch {
    // A broken store is a missing literal, and the shapes still apply.
  }
  add('user', roomName());
  // The sound output's name, as the system gives it — a Bluetooth device is
  // named by its owner — and every one with an offset remembered.
  add('device', output.name);
  try {
    const offsets = JSON.parse(localStorage.getItem('frameplayer.audioOffsets') ?? '{}') as Record<
      string,
      { name?: string }
    >;
    for (const o of Object.values(offsets)) add('device', o.name);
  } catch {
    // As above.
  }

  const models = [
    ...cast.devices.map((d) => d.model),
    ...cast.dlnaDevices.map((d) => d.model),
    lastCastSession()?.model ?? '',
  ]
    .filter(Boolean)
    .map((m) => m.toLowerCase());
  return out.filter(
    (l) => l.kind !== 'device' || !models.some((m) => m.includes(l.value.trim().toLowerCase())),
  );
}

export interface Report {
  text: string;
  version: string;
  os: string;
}

export async function buildReport(): Promise<Report> {
  const [collected, version, mpvVersion, ffmpegVersion, vo, ao, hwdecSetting] = await Promise.all([
    invoke<Collected>('diag_collect', { confRefused: player.confError !== null }),
    getVersion().catch(() => '?'),
    prop('mpv-version'),
    prop('ffmpeg-version'),
    prop('current-vo'),
    prop('current-ao'),
    prop('hwdec'),
  ]);
  applyState(collected.state);

  // Rosetta on a Mac; on Windows, an x64 copy on an ARM64 machine.
  const emulated = collected.os.startsWith('macOS') ? ' (Rosetta)' : ' (emulated on ARM64)';
  const os = `${collected.os}, ${collected.arch}${collected.translated ? emulated : ''}`;
  const conf = userConfOptionNames();
  const since = debugLog.since ? ` since ${utc(new Date(debugLog.since))}` : '';
  const summary: Array<[string, string]> = [
    ['Version', version],
    ['OS', os],
    ['Copy', `${collected.installed ? 'installed' : 'not installed'}${collected.portable ? ', portable' : ''}`],
    ['mpv', mpvVersion ?? (player.ready ? '?' : `not started${player.initError ? ` (${player.initError})` : ''}`)],
    ['FFmpeg', `${ffmpegVersion ?? '?'} (mpv), ${collected.ffmpeg} (thumbnails)`],
    ['Video output', `${vo ?? '-'}, hwdec setting ${hwdecSetting ?? '-'}`],
    ['Audio output', ao ?? '-'],
    ['Interface', locale()],
    [
      'Verbose log',
      debugLog.on ? `on${since}${debugLog.fromEnv ? ' (FP_CAST_DEBUG)' : ''}` : 'off',
    ],
    ['mpv.conf', conf.length ? `sets ${conf.join(', ')}` : 'nothing'],
  ];
  if (player.confError) summary.push(['mpv.conf refused', player.confError]);

  const mpvLog = collected.mpv_log;
  const parts: ReportParts = {
    generatedAt: new Date(),
    summary,
    playback: await playbackRows(),
    casting: castingRows(),
    torrent: torrentRows(),
    room: roomRows(),
    settings: storedSettings(),
    frontend: consoleLines(),
    native: { lines: collected.native, dropped: collected.native_dropped, capture: collected.capture },
    mpv: mpvLog && {
      ...mpvLog,
      source: mpvLog.source === 'mpv.conf' ? 'the file mpv.conf names' : "the player's",
    },
    mpvNote: '(no log file found)',
  };
  const { text, counts } = redact(assemble(parts), literals(collected));
  return { text: text + redactedLine(counts), version, os: collected.os };
}

/// A new issue on GitHub with a title and a short body. The report itself does
/// not fit in a URL — a few megabytes against a limit of a few kilobytes — and
/// a URL is the one thing here that is sent before anyone looks at it, so it
/// carries the version and the OS and asks for the saved file to be attached.
export function issueUrl(report: Report): string {
  const title = t('report.issue_title', { version: report.version });
  const body = t('report.issue_body', { version: report.version, os: report.os });
  return `${REPO_URL}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

export function reportFileName(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return `frame-player-report-${stamp}.txt`;
}
