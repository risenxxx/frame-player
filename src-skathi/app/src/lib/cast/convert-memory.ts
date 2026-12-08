/**
 * "Convert for the TV?" answered once for a kind of file, not once per file: a viewer casting a
 * season to the same television is asked at the first episode and, if they say so, not again.
 *
 * What is remembered is **why the question was asked, never what was asked about**: the television
 * (its stable key, with its name and model to find it again when that key moves — both known, never
 * a name alone) and the conversion's signature — which refusal raised it, the source
 * codec, the container where the refusal was the renderer's, the shape the conversion goes in, and
 * the size of the picture. No file name, path or title is ever in it.
 *
 * Only a "yes" is remembered, and only when the viewer turned on the dialog's switch. A "no" is not:
 * a remembered refusal would leave a television that silently does nothing, while a question asked
 * again costs one click. A remembered yes covers a picture of the same size class or a smaller one
 * (`sizeClass`: SD, 720p, 1080p — a class, not a resolution, so a yes for 1281×721 covers 1920×1080);
 * a larger class (more work for this computer, a bigger temporary copy) asks again, as does anything
 * else that differs. A picture whose size mpv did not give is no class at all: it matches nothing
 * remembered under a kind and is never remembered under one.
 *
 * The yes has a **scope**, picked in the dialog: this kind of file on this television (`kind`, all of
 * the above), or every file on this television (`device`: whatever it cannot show by itself is
 * converted, of any codec, container, shape or size — the conversion's own limits still hold, and an
 * unknown size is covered). It is matched by the television's key alone — never by name and model,
 * which a second set of the same model and name shares: a yes that wide must not pass to another
 * television, and a key that moved costs one question. There is no "this kind on any television": a
 * new set is asked about once.
 * A `device` yes takes the place of the `kind` ones under that television's key. Settings → TV lists the remembered
 * answers and forgets them.
 */

/// The television as this file needs it: a `TvDevice` (`state.svelte.ts`, which imports this file's
/// types — hence not imported here).
type Tv = { key: string; name: string; model: string };

const KEY = 'frameplayer.cast-convert-allowed';
/// A bound on what a long life of televisions and files leaves behind; the oldest go first.
const MAX = 40;

/// The picture's size as the conversion's cost scales with it: the encode is limited to 1080p
/// (`pictureLimit`), so these three cover everything a conversion is offered for. The boundaries, on
/// the long and the short side: SD up to 1024×576, 720p up to 1280×720, 1080p anything above.
export type SizeClass = 'sd' | 'hd' | 'fhd';
const SIZE_ORDER: readonly SizeClass[] = ['sd', 'hd', 'fhd'];

export function sizeClass(width: number, height: number): SizeClass | null {
  // Unknown (mpv gave no size, or none yet): never the smallest class by default — see `size` below.
  if (!(width > 0 && height > 0)) return null;
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (long <= 1024 && short <= 576) return 'sd';
  if (long <= 1280 && short <= 720) return 'hd';
  return 'fhd';
}

/**
 * What made the question necessary. `codec`: the Cast receiver does not decode the video codec, so
 * the container plays no part. `refused`: a DLNA renderer took the file and could not open it, and
 * which of the codec and the container it choked on is not known, so both are part of it.
 */
export interface ConvertSignature {
  why: 'codec' | 'refused';
  /// mpv's `video-format` of the source ("mpeg4", "vc1").
  codec: string;
  /// The source's extension, for `refused` only; empty for `codec`.
  container: string;
  /// The shape the conversion goes in: HLS for a Cast receiver, one MPEG-TS for a renderer.
  target: 'hls' | 'ts';
  /// `null` when the picture's size is unknown: such a signature matches no remembered yes and is not
  /// remembered (a guessed class would let a small yes cover a large file, or save a large file small).
  size: SizeClass | null;
}

export function convertSignature(
  why: ConvertSignature['why'],
  codec: string,
  container: string,
  target: ConvertSignature['target'],
  width: number | null,
  height: number | null,
): ConvertSignature {
  return {
    why,
    codec: codec.toLowerCase(),
    container: why === 'refused' ? container.toLowerCase() : '',
    target,
    size: width === null || height === null ? null : sizeClass(width, height),
  };
}

/// How far a remembered yes reaches on its television: one kind of file, or every file.
export type ConvertScope = 'kind' | 'device';

/// The television a remembered yes is about: its key, and its name and model to find it by.
interface AllowedDevice {
  device: string;
  name: string;
  model: string;
}

/// One remembered "yes": the television, and for a `kind` the signature — nothing about the file.
/// An entry stored before scopes existed has none and is a `kind`.
export type ConvertAllowance =
  | (AllowedDevice & ConvertSignature & { scope?: 'kind'; size: SizeClass })
  | (AllowedDevice & { scope: 'device' });

function isKind(entry: ConvertAllowance): entry is Extract<ConvertAllowance, ConvertSignature> {
  return entry.scope !== 'device';
}

export function loadAllowances(): ConvertAllowance[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter(isAllowance) : [];
  } catch {
    return [];
  }
}

function isAllowance(value: unknown): value is ConvertAllowance {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (!(typeof v.device === 'string' && typeof v.name === 'string' && typeof v.model === 'string')) return false;
  if (v.scope === 'device') return true;
  return (
    (v.scope === undefined || v.scope === 'kind') &&
    (v.why === 'codec' || v.why === 'refused') &&
    typeof v.codec === 'string' &&
    typeof v.container === 'string' &&
    (v.target === 'hls' || v.target === 'ts') &&
    SIZE_ORDER.includes(v.size as SizeClass)
  );
}

function save(all: readonly ConvertAllowance[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all.slice(-MAX)));
  } catch {
    // not critical: the question is simply asked again
  }
}

/// The same television: its key, or — when the key moved (a new UDN, a lost Cast half) — the name
/// and model a person would recognise it by, as the transport profile finds it. Only both, and only
/// when both are known: a set found by the unicast sweep may give no model, and two televisions
/// called "Living room" are then one name and nothing else — a yes for one is not the other's.
function sameDevice(entry: AllowedDevice, device: Tv): boolean {
  if (entry.device === device.key) return true;
  return entry.name !== '' && entry.model !== '' && entry.name === device.name && entry.model === device.model;
}

function sameKind(entry: ConvertSignature, sig: ConvertSignature): boolean {
  return entry.why === sig.why && entry.codec === sig.codec && entry.container === sig.container && entry.target === sig.target;
}

/// Whether the viewer already said "convert, don't ask again": for every file on this television, or
/// for this kind of file on it at this size class or a larger one. An unknown size is allowed only by
/// the first.
export function conversionAllowed(device: Tv, sig: ConvertSignature): boolean {
  const size = sig.size === null ? -1 : SIZE_ORDER.indexOf(sig.size);
  return loadAllowances().some((entry) => {
    if (!isKind(entry)) return entry.device === device.key;
    if (!sameDevice(entry, device)) return false;
    return size >= 0 && sameKind(entry, sig) && SIZE_ORDER.indexOf(entry.size) >= size;
  });
}

/// Remember a "yes" under `scope`. A `kind` entry for the same television and kind is replaced by the
/// larger of the two sizes, so the list holds one line per kind; a signature with no known size is not
/// remembered as a kind. A `device` entry replaces the entries under that television's key — not
/// those matched by name and model, which may be another television's.
export function allowConversion(device: Tv, sig: ConvertSignature, scope: ConvertScope = 'kind'): void {
  const all = loadAllowances();
  const who: AllowedDevice = { device: device.key, name: device.name, model: device.model };
  if (scope === 'device') {
    save([...all.filter((entry) => entry.device !== device.key), { ...who, scope: 'device' }]);
    return;
  }
  const known = sig.size;
  if (known === null) return;
  // Already covered by a yes for the whole television: nothing narrower is added beside it.
  if (all.some((entry) => !isKind(entry) && entry.device === device.key)) return;
  const previous = all.find(
    (entry): entry is Extract<ConvertAllowance, ConvertSignature> => isKind(entry) && sameDevice(entry, device) && sameKind(entry, sig),
  );
  const size =
    previous && SIZE_ORDER.indexOf(previous.size) > SIZE_ORDER.indexOf(known) ? previous.size : known;
  const rest = all.filter((entry) => entry !== previous);
  rest.push({ ...who, ...sig, scope: 'kind', size });
  save(rest);
}

/// Forget one remembered answer (by its place in `loadAllowances()`), or all of them.
export function forgetConversions(index?: number): void {
  if (index === undefined) {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // nothing to forget
    }
    return;
  }
  save(loadAllowances().filter((_, i) => i !== index));
}

/// How a size is said: the formats' own names, the same in every language.
export function sizeLabel(size: SizeClass): string {
  return size === 'sd' ? 'SD' : size === 'hd' ? '720p' : '1080p';
}
