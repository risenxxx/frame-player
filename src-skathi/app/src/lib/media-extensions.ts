/**
 * The extensions the player counts as video and as audio — a leaf, so the
 * room's code (`sync/caps.ts`) can tell a direct link to a media file from a
 * page without importing the host. `player/files.ts` re-exports both.
 */

/// **One list for what counts as video and one for audio.** A folder queue, a
/// torrent's file list, a drop and the open dialog all sort a file by these —
/// kept twice in version 1, the two had drifted (`.rmvb` was queued from a
/// folder but never associated, issue #76). The set is what FFmpeg actually
/// demuxes, not every extension mpv will try. Version 2's packaging registers
/// the player for no file type yet; when it does, it is written from these.
export const VIDEO_EXTENSIONS = [
  'mp4', 'm4v', 'mkv', 'mk3d', 'webm', 'avi', 'divx', 'mov', 'wmv', 'asf', 'flv', 'f4v',
  'ts', 'm2ts', 'mts', 'm2t', 'mpg', 'mpeg', 'm2v', 'vob', 'evo', 'ogv', 'ogm', '3gp', '3g2',
  'rm', 'rmvb', 'mxf', 'dv', 'wtv', 'y4m',
];
export const AUDIO_EXTENSIONS = [
  'mp3', 'm4a', 'm4b', 'aac', 'flac', 'wav', 'w64', 'ogg', 'oga', 'opus', 'wma', 'aif', 'aiff',
  'mka', 'ac3', 'eac3', 'dts', 'wv', 'ape', 'mp2', 'mpc', 'tta', 'tak', 'amr', 'au', 'caf',
  'dsf', 'dff', 'ra', 'weba',
];
