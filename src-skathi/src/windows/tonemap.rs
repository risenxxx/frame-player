//! The storyboard's HDR cells tone-mapped the way playback's mpv maps the picture (ROADMAP-v2 V2-12, step 5),
//! Windows. A cell (thumbs.rs `thumb_get_pq`) is the file's own PQ signal in BT.2020; the exact frame that
//! replaces it on the preview layer, and playback, come from mpv drawing to the display's peak. For a file
//! whose light goes above that peak mpv compresses it, so without this a cell was up to four times brighter
//! than the frame it hands over to (a 1000-nit grey of a 4000-nit master: 975 nits against 424).
//!
//! What mpv does here, read from libplacebo (v7, API 399, the one this libmpv carries; its shader as mpv's
//! trace log prints it) and from mpv's options (`--tone-mapping=auto` is libplacebo's `spline`;
//! `--hdr-compute-peak=no` on both cores, so no measured scene metadata, no dynamic target and no
//! mastering-peak clip; `--hdr-contrast-recovery=0`). The values are mpv's own, read from playback's core
//! (`read_params`):
//!
//! - **The curve**: `spline` in PQ from the source's range (mastering `max-luma`, else MaxCLL, else 10 000
//!   nits; HDR10+ `scene-max` widens it) to the target's (`target-peak`), through a knee picked as in
//!   `st2094_pick_knee`. Sampled into a 256-entry table and read with linear interpolation, as the shader does.
//! - **Where it applies**: per cone (LMS of the IPT model, in the mastering display's primaries when the
//!   container holds them), blended toward a chromaticity-preserving gain taken from the curve at the
//!   pixel's largest RGB channel, by `--hdr-film-strength` (0.3) and how deep into the shoulder the pixel is.
//!   A channel above the curve's range is clipped by the table's edge: mpv does that even to a 1000-nit
//!   master on a 1038-nit display (its black point is not the display's, so the curve is not a no-op).
//! - **The gamut map** (`perceptual`): from the mastering primaries to BT.2020 clipped to them. A no-op for a
//!   BT.2020 master, but not for P3, the usual one: P3's red lies a hair outside BT.2020, so the map runs, and
//!   it soft-clips saturated channels above 70 % of the display's peak. Reproduced point by point, with each
//!   hue's most saturated colour (`saturate`, a search) found once per table at 1024 hues.
//!
//! All of it is a function of the pixel's three PQ codes, so it is baked into a 3D table over the cell's
//! 8-bit codes (`Lut`), built once per file and display state and read with tetrahedral interpolation; in
//! the cubes where interpolating misses (a channel clipping, the gamut map's fold) the model answers per
//! pixel, memoised. The model (`Model`) is the shader transcribed in `f32`; the table only samples it.

use std::sync::{Arc, Mutex};

// ---- PQ -----------------------------------------------------------------------------------------------

const M1: f32 = 2610.0 / 4096.0 / 4.0;
const M2: f32 = 2523.0 / 4096.0 * 128.0;
const C1: f32 = 3424.0 / 4096.0;
const C2: f32 = 2413.0 / 4096.0 * 32.0;
const C3: f32 = 2392.0 / 4096.0 * 32.0;
/// libplacebo's reference white: 1.0 of its "normalized" light.
const SDR_WHITE: f32 = 203.0;
/// The sentinel below which a black level is "infinite contrast" (`PL_COLOR_HDR_BLACK`).
const HDR_BLACK: f32 = 1e-6;

/// PQ code → light, 1.0 = 10 000 nits (the shader's `pq_eotf`).
fn eotf(x: f32) -> f32 {
    let x = x.max(0.0).powf(1.0 / M2);
    ((x - C1).max(0.0) / (C2 - C3 * x)).powf(1.0 / M1)
}

/// Light, 1.0 = 10 000 nits → PQ code (the shader's `pq_eotf_inv`).
fn oetf(x: f32) -> f32 {
    let x = x.max(0.0).powf(M1);
    ((C1 + C2 * x) / (1.0 + C3 * x)).powf(M2)
}

fn nits_to_pq(n: f32) -> f32 {
    if n == 0.0 {
        0.0
    } else {
        oetf(n.max(0.0) / 10_000.0)
    }
}

fn pq_to_nits(x: f32) -> f32 {
    if x == 0.0 {
        0.0
    } else {
        eotf(x.min(1.0)) * 10_000.0
    }
}

fn mix(a: f32, b: f32, x: f32) -> f32 {
    x * b + (1.0 - x) * a
}

fn smoothstep(e0: f32, e1: f32, x: f32) -> f32 {
    if e0 == e1 {
        return if x >= e0 { 1.0 } else { 0.0 };
    }
    let x = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

// ---- matrices -----------------------------------------------------------------------------------------

type M3 = [[f32; 3]; 3];

fn mul(a: &M3, b: &M3) -> M3 {
    let mut m = [[0.0; 3]; 3];
    for (i, row) in m.iter_mut().enumerate() {
        for (j, v) in row.iter_mut().enumerate() {
            *v = (0..3).map(|k| a[i][k] * b[k][j]).sum();
        }
    }
    m
}

fn apply(m: &M3, v: [f32; 3]) -> [f32; 3] {
    [0, 1, 2].map(|i| m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2])
}

fn invert(m: &M3) -> M3 {
    let [[a, b, c], [d, e, f], [g, h, i]] = *m;
    let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    let s = 1.0 / det;
    [
        [(e * i - f * h) * s, (c * h - b * i) * s, (b * f - c * e) * s],
        [(f * g - d * i) * s, (a * i - c * g) * s, (c * d - a * f) * s],
        [(d * h - e * g) * s, (b * g - a * h) * s, (a * e - b * d) * s],
    ]
}

/// Primaries and white point as CIE xy: red, green, blue, white.
pub type Prim = [[f32; 2]; 4];
pub const BT2020: Prim = [[0.708, 0.292], [0.170, 0.797], [0.131, 0.046], [0.3127, 0.3290]];

fn rgb2xyz(p: &Prim) -> M3 {
    let xyz = |[x, y]: [f32; 2]| [x / y, 1.0, (1.0 - x - y) / y];
    let (r, g, b, w) = (xyz(p[0]), xyz(p[1]), xyz(p[2]), xyz(p[3]));
    let m = [[r[0], g[0], b[0]], [r[1], g[1], b[1]], [r[2], g[2], b[2]]];
    let s = apply(&invert(&m), w);
    [0, 1, 2].map(|i| [m[i][0] * s[0], m[i][1] * s[1], m[i][2] * s[2]])
}

/// `pl_ipt_rgb2lms`: Hunt–Pointer–Estévez with 4 % crosstalk, after the primaries' XYZ. A white point other
/// than D65 would be adapted first; HDR10 masters are D65, so that step is left out.
fn ipt_rgb2lms(p: &Prim) -> M3 {
    const HPE: M3 = [[0.40024, 0.70760, -0.08081], [-0.22630, 1.16532, 0.04570], [0.0, 0.0, 0.91822]];
    let c = 0.04;
    let x: M3 = [[1.0 - 2.0 * c, c, c], [c, 1.0 - 2.0 * c, c], [c, c, 1.0 - 2.0 * c]];
    mul(&mul(&x, &HPE), &rgb2xyz(p))
}

// ---- what mpv runs with ---------------------------------------------------------------------------------

/// What decides the mapping, as read from playback's mpv (mpv.rs, its control thread): the file's static
/// HDR metadata, the target, and the tone-mapping options. Compared whole: a change makes a new table.
#[derive(Clone, Debug, PartialEq)]
pub struct Params {
    /// `video-params/max-luma`, `min-luma`, `max-cll` (nits; 0 = absent) and HDR10+ `scene-max-r/g/b`.
    pub max_luma: f32,
    pub min_luma: f32,
    pub max_cll: f32,
    pub scene_max: [f32; 3],
    /// HDR10+ `scene-avg` or measured `max-pq-y`: dynamic metadata this model does not follow.
    pub dynamic: bool,
    /// The mastering display's primaries (`prim-*`), when the file gives its own.
    pub mastering: Option<Prim>,
    /// `video-target-params/max-luma` and `min-luma`: the display's peak and black, as mpv targets them.
    pub target_max: f32,
    pub target_min: f32,
    /// `tone-mapping`, `hdr-film-strength`, `hdr-contrast-recovery`, `inverse-tone-mapping`.
    pub curve: String,
    pub film_strength: f32,
    pub contrast_recovery: f32,
    pub inverse: bool,
    /// `gamut-mapping-mode`, and `target-gamut` when it is set.
    pub gamut_mode: String,
    pub target_gamut: bool,
    /// `tone-mapping-knee-*`, `-slope-*`, `-spline-contrast` (`pl_tone_map_constants`, defaults 0.4, 0.1,
    /// 0.8, 0.4, 1.5, 0.2, 0.5).
    pub knee_adaptation: f32,
    pub knee_minimum: f32,
    pub knee_maximum: f32,
    pub knee_default: f32,
    pub slope_tuning: f32,
    pub slope_offset: f32,
    pub spline_contrast: f32,
}

impl Params {
    /// libplacebo's defaults with a source and a target, for the tests.
    #[cfg(test)]
    fn hdr10(max_luma: f32, min_luma: f32, max_cll: f32, mastering: Option<Prim>, target_max: f32) -> Self {
        Params {
            max_luma,
            min_luma,
            max_cll,
            scene_max: [0.0; 3],
            dynamic: false,
            mastering,
            target_max,
            target_min: 0.0,
            curve: "auto".into(),
            film_strength: 0.3,
            contrast_recovery: 0.0,
            inverse: false,
            gamut_mode: "auto".into(),
            target_gamut: false,
            knee_adaptation: 0.4,
            knee_minimum: 0.1,
            knee_maximum: 0.8,
            knee_default: 0.4,
            slope_tuning: 1.5,
            slope_offset: 0.2,
            spline_contrast: 0.5,
        }
    }

    /// Why this model would not be mpv's (a setting it does not reproduce), if so.
    pub fn unsupported(&self) -> Option<String> {
        if !matches!(self.curve.as_str(), "auto" | "spline" | "clip") {
            return Some(format!("tone-mapping={}", self.curve));
        }
        if self.contrast_recovery > 0.0 {
            return Some(format!("hdr-contrast-recovery={}", self.contrast_recovery));
        }
        if self.inverse {
            return Some("inverse-tone-mapping".into());
        }
        if !matches!(self.gamut_mode.as_str(), "auto" | "perceptual" | "clip") {
            return Some(format!("gamut-mapping-mode={}", self.gamut_mode));
        }
        if self.target_gamut {
            return Some("target-gamut".into());
        }
        if self.dynamic {
            return Some("dynamic HDR metadata".into());
        }
        None
    }
}

// ---- the model ----------------------------------------------------------------------------------------

/// `pl_shader_color_map_ex` for a PQ BT.2020 source onto a PQ BT.2020 target, without peak detection,
/// contrast recovery or gamut mapping: everything in PQ (0..1) unless named otherwise.
pub struct Model {
    /// Neither tone nor gamut mapping (the shader's fast path): the picture passes unchanged.
    noop: bool,
    tone: bool,
    gamut: Option<Gamuts>,
    clip: bool,
    in_min: f32,
    in_max: f32,
    out_min: f32,
    out_max: f32,
    /// The curve sampled as the shader's table.
    lut: Vec<f32>,
    /// BT.2020 → the tone-mapping space (the mastering primaries, or none).
    to_space: Option<M3>,
    rgb2lms: M3,
    lms2rgb_src: M3,
    /// The tone-mapping space's LMS → BT.2020 RGB, the shader's last step.
    lms2rgb_dst: M3,
    film: f32,
    knee_in: f32,
    knee_gain: f32,
}

/// `pl_tone_map_params` after `pl_tone_map_params_infer` and the color map's own adjustments.
#[derive(Clone, Copy)]
struct Tone {
    in_min: f32,
    in_max: f32,
    out_min: f32,
    out_max: f32,
}

impl Model {
    pub fn new(p: &Params) -> Model {
        // pl_color_space_nominal_luma_ex: static metadata, clamped to the sane range; MaxCLL only without a
        // mastering peak; HDR10+ scene maxima instead of both when present.
        let hdr_min = nits_to_pq(HDR_BLACK);
        let clamp = |v: f32| if v != 0.0 { v.clamp(hdr_min, 1.0) } else { 0.0 };
        let mut in_max = clamp(nits_to_pq(if p.max_luma > 0.0 { p.max_luma } else { p.max_cll }));
        let mut in_min = clamp(nits_to_pq(p.min_luma));
        if in_max != 0.0 && in_min >= in_max {
            (in_min, in_max) = (0.0, 0.0);
        }
        if in_max == 0.0 {
            in_max = 1.0; // PQ's nominal peak, 10 000 nits
        }
        if in_min == 0.0 {
            in_min = hdr_min;
        }
        let out_max = clamp(nits_to_pq(p.target_max)).max(if p.target_max > 0.0 { 0.0 } else { 1.0 });
        let out_min = if p.target_min > 0.0 { clamp(nits_to_pq(p.target_min)) } else { hdr_min };
        let mut t = Tone { in_min, in_max, out_min, out_max };
        // pl_tone_map_params_infer: the input peak no lower than the target's (capped at 100 nits).
        t.in_max = t.in_max.max(t.out_max.min(nits_to_pq(100.0)));
        if (t.in_max - t.out_max).abs() < 1e-6 {
            t.out_max = t.in_max;
        }
        if (t.in_min - t.out_min).abs() < 1e-6 {
            t.out_min = t.in_min;
        }
        let black = |v: f32| if v <= hdr_min { 0.0 } else { v };
        t.in_min = black(t.in_min);
        t.out_min = black(t.out_min);
        // Never above the source: the curve covers at least the target, and HDR10+'s brightest channel.
        t.in_max = t.in_max.max(t.out_max);
        let scene = p.scene_max.iter().cloned().fold(0.0f32, f32::max);
        if scene > 0.0 {
            t.in_max = t.in_max.max(nits_to_pq(scene));
        }
        // pl_tone_map_params_noop, in nits.
        let (i0, i1, o0, o1) = (pq_to_nits(t.in_min), pq_to_nits(t.in_max), pq_to_nits(t.out_min), pq_to_nits(t.out_max));
        let tone = !((i0 - o0).abs() < 1e-4 && i1 < o1 + 1e-2 && o1 < i1 + 1e-2);

        // The tone-mapping space: the mastering display's primaries when the container holds them (`use_mastering_space`).
        let space = p.mastering.filter(|m| {
            let valid = rgb2xyz(m).iter().flatten().all(|v| v.is_finite());
            let differs = m.iter().zip(BT2020.iter()).any(|(a, b)| (a[0] - b[0]).abs() > 1e-6 || (a[1] - b[1]).abs() > 1e-6);
            valid && differs && {
                // `use_mastering_space`: no coefficient of mastering → container below -0.01.
                let m2c = mul(&invert(&rgb2xyz(&BT2020)), &rgb2xyz(m));
                m2c.iter().flatten().all(|v| *v >= -0.01)
            }
        });
        let to_space = space.map(|m| mul(&invert(&rgb2xyz(&m)), &rgb2xyz(&BT2020)));
        let sp = space.unwrap_or(BT2020);
        let rgb2lms = ipt_rgb2lms(&sp);
        let lms2rgb_src = invert(&rgb2lms);
        let lms2rgb_dst = invert(&ipt_rgb2lms(&BT2020));
        // The gamut map: from the tone-mapping space to the target's primaries, which (no gamut expansion) are
        // clipped to the source's first; nothing left to do when the two are then the same.
        let gamut = (p.gamut_mode != "clip")
            .then(|| primaries_clip(&BT2020, &sp))
            .filter(|out| compatible(out, &sp) && !(superset(out, &sp) && same(out, &sp)))
            .map(|out| Gamuts::new(&sp, &out, 0.0, t.out_max));
        let noop = !tone && gamut.is_none();

        let clip = p.curve == "clip";
        let lut = if clip { Vec::new() } else { spline_lut(&t, p, 256) };
        let mut m = Model {
            noop,
            tone,
            gamut,
            clip,
            in_min: t.in_min,
            in_max: t.in_max,
            out_min: t.out_min,
            out_max: t.out_max,
            lut,
            to_space,
            rgb2lms,
            lms2rgb_src,
            lms2rgb_dst,
            film: p.film_strength.clamp(0.0, 2.0),
            knee_in: 0.0,
            knee_gain: 1.0,
        };
        // The film response's knee: the curve's default knee, through the curve.
        let knee = mix(t.in_min, t.in_max, p.knee_default.clamp(p.knee_minimum, p.knee_maximum))
            .clamp(mix(t.in_min, t.in_max, p.knee_minimum), mix(t.in_min, t.in_max, p.knee_maximum));
        m.knee_in = pq_to_nits(knee) / 10_000.0;
        let knee_out = pq_to_nits(m.curve(knee)) / 10_000.0;
        let flare = pq_to_nits(t.out_min) / 10_000.0;
        m.knee_gain = (knee_out - flare).max(1e-9) / m.knee_in.max(1e-9);
        m
    }

    /// Whether the picture goes through unchanged.
    pub fn is_noop(&self) -> bool {
        self.noop
    }

    /// The source and target peaks the curve runs between, in nits.
    pub fn peaks(&self) -> (f32, f32) {
        (pq_to_nits(self.in_max), pq_to_nits(self.out_max))
    }

    /// `tone_map(x)`: the table, read as the shader reads it (clamped at both ends, linear in between).
    fn curve(&self, x: f32) -> f32 {
        if self.clip {
            return x.clamp(self.in_min, self.in_max);
        }
        let n = self.lut.len();
        let t = ((x - self.in_min) / (self.in_max - self.in_min)).clamp(0.0, 1.0) * (n - 1) as f32;
        let i = (t.floor() as usize).min(n - 2);
        mix(self.lut[i], self.lut[i + 1], t - i as f32)
    }

    /// One pixel, PQ BT.2020 in and out.
    pub fn map(&self, pq: [f32; 3]) -> [f32; 3] {
        if self.noop {
            return pq;
        }
        // Linear, 1.0 = SDR white (pl_shader_linearize), in the tone-mapping space.
        let scale = 10_000.0 / SDR_WHITE;
        let mut color = pq.map(|v| eotf(v) * scale);
        if let Some(m) = &self.to_space {
            color = apply(m, color);
        }
        if self.tone {
            color = self.tone_map(color);
        }
        // ipt_convert, the gamut map (the shader's 3D table, read at its clamped edges), and back to BT.2020
        // through LMS: not an identity even without a gamut map, since the round trip goes through PQ,
        // whose encode clamps a negative cone at zero.
        let lmspq = apply(&self.rgb2lms, color).map(|v| oetf(v / scale));
        let mut ipt = apply(&LMS2IPT, lmspq);
        if let Some(g) = &self.gamut {
            ipt = g.perceptual(ipt);
        }
        let lms = apply(&IPT2LMS, ipt).map(|v| eotf(v.clamp(0.0, 1.0)));
        apply(&self.lms2rgb_dst, lms).map(|v| oetf(v.max(0.0)))
    }

    /// The tone map of the shader, in the tone-mapping space's linear light (1.0 = SDR white).
    fn tone_map(&self, color: [f32; 3]) -> [f32; 3] {
        let scale = 10_000.0 / SDR_WHITE;
        // ipt_convert: LMS, and LMS in PQ.
        let lms = apply(&self.rgb2lms, color);
        let lmspq = lms.map(|v| oetf(v / scale));
        let tm_o = lmspq.map(|v| eotf(self.curve(v)));
        // The chromaticity-preserving gain, from the largest channel.
        let lx = (color[0].max(color[1]).max(color[2]) / scale).clamp(0.0, 1.0);
        let ox = eotf(self.curve(oetf(lx)));
        let fl = pq_to_nits(self.out_min) / 10_000.0;
        let ga = (ox - fl).max(0.0) / lx.max(1e-9);
        let mut u = if lx > self.knee_in { (1.0 - ga / self.knee_gain).clamp(0.0, 1.0) } else { 0.0 };
        u *= u;
        let lmax = lms[0].max(lms[1]).max(lms[2]).max(1e-9);
        let r = [0, 1, 2].map(|i| {
            let s = (lms[i] / lmax).clamp(0.0, 1.0);
            let w = self.film * mix(s, 1.0, u);
            mix(lms[i] * ga / scale, tm_o[i] - fl, w)
        });
        apply(&self.lms2rgb_src, r.map(|v| (fl + v) * scale))
    }
}

/// `pl_tone_map_generate` with `pl_tone_map_spline`, `n` samples over the input range, in PQ.
fn spline_lut(t: &Tone, p: &Params, n: usize) -> Vec<f32> {
    // fix_constants
    let eps = 1e-6;
    let ka = p.knee_adaptation.clamp(0.0, 1.0);
    let kmin = p.knee_minimum.clamp(eps, 0.5 - eps);
    let kmax = p.knee_maximum.clamp(0.5 + eps, 1.0 - eps);
    let kdef = p.knee_default.clamp(kmin, kmax);
    let st = p.slope_tuning.clamp(0.0, 10.0);
    let so = p.slope_offset.clamp(0.0, 1.0);
    let sc = p.spline_contrast.clamp(0.0, 1.5);
    // st2094_pick_knee, with no scene average.
    let (smin, smax, dmin, dmax) = (t.in_min, t.in_max, t.out_min, t.out_max);
    let src_knee = mix(smin, smax, kdef).clamp(mix(smin, smax, kmin), mix(smin, smax, kmax));
    let target = (src_knee - smin) / (smax - smin);
    let adapted = mix(dmin, dmax, target);
    let tuning = 1.0 - smoothstep(kmax, kdef, target) * smoothstep(kmin, kdef, target);
    let mut adaptation = mix(ka, 1.0, tuning);
    adaptation = mix(1.0, adaptation, smoothstep(dmin, mix(dmin, dmax, kmin), src_knee));
    let dst_knee = mix(src_knee, adapted, adaptation).clamp(mix(dmin, dmax, kmin), mix(dmin, dmax, kmax));
    // spline
    let mut slope = (dst_knee - dmin) / (src_knee - smin);
    let ratio = (st * (smax / dmax - 1.0)).clamp(so, 1.0 + so);
    slope = slope.powf((1.0 - sc) * ratio);
    let (in_min, in_max) = (smin - src_knee, smax - src_knee);
    let (out_min, out_max) = (dmin - dst_knee, dmax - dst_knee);
    let pk = (slope * in_min - out_min) / (out_min * in_min);
    let qk = (slope * in_max - out_max) / (out_max * in_max);
    (0..n)
        .map(|i| {
            let x = mix(smin, smax, i as f32 / (n - 1) as f32) - src_knee;
            let y = slope * x / (1.0 + if x > 0.0 { qk } else { pk } * x) + dst_knee;
            y.clamp(dmin, dmax)
        })
        .collect()
}

// ---- the gamut map -----------------------------------------------------------------------------------

const LMS2IPT: M3 = [[0.4000, 0.4000, 0.2000], [4.4550, -4.8510, 0.3960], [0.8056, 0.3572, -1.1628]];
const IPT2LMS: M3 = [[1.0, 0.097_568_93, 0.205_226_43], [1.0, -0.113_876_485, 0.133_217_16], [1.0, 0.032_615_11, -0.676_887_2]];

fn line(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1])
}

fn in_gamut_xy(p: [f32; 2], g: &Prim) -> bool {
    let d = [line(p, g[0], g[1]), line(p, g[1], g[2]), line(p, g[2], g[0])];
    !(d.iter().any(|v| *v < -1e-6) && d.iter().any(|v| *v > 1e-6))
}

/// `pl_primaries_superset`
fn superset(a: &Prim, b: &Prim) -> bool {
    (0..3).all(|i| in_gamut_xy(b[i], a))
}

/// `pl_raw_primaries_equal` (with `pl_cie_xy_equal`'s tolerance).
fn same(a: &Prim, b: &Prim) -> bool {
    a.iter().zip(b.iter()).all(|(p, q)| (p[0] - q[0]).abs() < 1e-4 && (p[1] - q[1]).abs() < 1e-4)
}

/// `pl_primaries_compatible`
fn compatible(a: &Prim, b: &Prim) -> bool {
    let d = |p: [f32; 2], q: [f32; 2]| (p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2);
    (0..3).all(|i| (0..3).all(|j| i == j || d(a[i], b[i]) < d(a[i], b[j])))
}

/// `pl_primaries_clip`: `src`'s primaries clipped into `dst`'s triangle.
fn primaries_clip(src: &Prim, dst: &Prim) -> Prim {
    let inter = |a: [f32; 2], b: [f32; 2], c: [f32; 2], d: [f32; 2]| {
        let det = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
        let t = ((a[0] - c[0]) * (c[1] - d[1]) - (a[1] - c[1]) * (c[0] - d[0])) / det;
        if t != 0.0 {
            [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
        } else {
            [0.0, 0.0]
        }
    };
    let clip = |x: [f32; 2], y: [f32; 2], z: [f32; 2], a: [f32; 2], b: [f32; 2], c: [f32; 2]| {
        let (d1, d2) = (line(y, a, b), line(y, b, c));
        if d1 <= 0.0 && d2 <= 0.0 {
            y
        } else if d1 > 0.0 && d2 > 0.0 {
            b
        } else if d1 > 0.0 {
            inter(a, b, y, z)
        } else {
            inter(x, y, b, c)
        }
    };
    let (s, d) = (src, dst);
    [clip(s[1], s[0], s[2], d[1], d[0], d[2]), clip(s[2], s[1], s[0], d[2], d[1], d[0]), clip(s[0], s[2], s[1], d[0], d[2], d[1]), s[3]]
}

/// One side of the gamut map (`struct gamut`): its LMS matrices and its range, in PQ and in RGB.
struct Side {
    rgb2lms: M3,
    lms2rgb: M3,
    min_luma: f32,
    max_luma: f32,
    min_rgb: f32,
    max_rgb: f32,
    /// `saturate` at `HUES` hues over [-π, π]: the most saturated colour there, (I, C).
    peaks: Vec<[f32; 2]>,
}

const HUES: usize = 1024;
const MAX_DELTA: f32 = 5e-5;

impl Side {
    fn new(p: &Prim, min_luma: f32, max_luma: f32) -> Side {
        let rgb2lms = ipt_rgb2lms(p);
        let mut s = Side { rgb2lms, lms2rgb: invert(&rgb2lms), min_luma, max_luma, min_rgb: eotf(min_luma) - 1e-6, max_rgb: eotf(max_luma) + 1e-6, peaks: Vec::new() };
        s.peaks = (0..HUES).map(|i| s.saturate(mix(-std::f32::consts::PI, std::f32::consts::PI, i as f32 / (HUES - 1) as f32))).collect();
        s
    }

    fn rgb2ipt(&self, rgb: [f32; 3]) -> [f32; 3] {
        apply(&LMS2IPT, apply(&self.rgb2lms, rgb).map(oetf))
    }

    fn ipt2rgb(&self, ipt: [f32; 3]) -> [f32; 3] {
        apply(&self.lms2rgb, apply(&IPT2LMS, ipt).map(|v| eotf(v.clamp(0.0, 1.0))))
    }

    fn ingamut(&self, ipt: [f32; 3]) -> bool {
        let lmspq = apply(&IPT2LMS, ipt);
        if lmspq.iter().any(|v| *v < self.min_luma || *v > self.max_luma) {
            return false;
        }
        apply(&self.lms2rgb, lmspq.map(eotf)).iter().all(|v| *v >= self.min_rgb && *v <= self.max_rgb)
    }

    fn desat_bounded(&self, i: f32, h: f32, mut cmin: f32, mut cmax: f32) -> [f32; 2] {
        if i <= self.min_luma {
            return [self.min_luma, 0.0];
        }
        if i >= self.max_luma {
            return [self.max_luma, 0.0];
        }
        let max_di = i * MAX_DELTA;
        let mut c = (cmin + cmax) / 2.0;
        loop {
            if self.ingamut(ich2ipt(i, c, h)) {
                cmin = c;
            } else {
                cmax = c;
            }
            c = (cmin + cmax) / 2.0;
            if cmax - cmin <= max_di {
                return [i, c];
            }
        }
    }

    /// The most saturated colour of the gamut at a hue (golden-section search over I).
    fn saturate(&self, h: f32) -> [f32; 2] {
        const INVPHI: f32 = 0.618_034;
        const INVPHI2: f32 = 0.381_966;
        let (mut lo, mut hi) = ([self.min_luma, 0.0], [self.max_luma, 0.0]);
        let mut de = hi[0] - lo[0];
        let mut a = self.desat_bounded(lo[0] + INVPHI2 * de, h, 0.0, 0.5);
        let mut b = self.desat_bounded(lo[0] + INVPHI * de, h, 0.0, 0.5);
        while de > MAX_DELTA {
            de *= INVPHI;
            if a[1] > b[1] {
                hi = b;
                b = a;
                a = self.desat_bounded(lo[0] + INVPHI2 * de, h, lo[1] - MAX_DELTA, 0.5);
            } else {
                lo = a;
                a = b;
                b = self.desat_bounded(lo[0] + INVPHI * de, h, hi[1] - MAX_DELTA, 0.5);
            }
        }
        let _ = hi;
        if a[1] > b[1] {
            a
        } else {
            b
        }
    }

    fn peak(&self, h: f32) -> [f32; 2] {
        let t = ((h + std::f32::consts::PI) / (2.0 * std::f32::consts::PI)).clamp(0.0, 1.0) * (HUES - 1) as f32;
        let i = (t.floor() as usize).min(HUES - 2);
        let f = t - i as f32;
        let (p, q) = (self.peaks[i], self.peaks[i + 1]);
        [mix(p[0], q[0], f), mix(p[1], q[1], f)]
    }
}

fn ich2ipt(i: f32, c: f32, h: f32) -> [f32; 3] {
    [i, c * h.cos(), c * h.sin()]
}

/// `pl_gamut_map_perceptual` with libplacebo's constants (deadzone 0.3, strength 0.8, soft-clip knee 0.7).
struct Gamuts {
    src: Side,
    dst: Side,
}

impl Gamuts {
    fn new(src: &Prim, dst: &Prim, min_luma: f32, max_luma: f32) -> Gamuts {
        Gamuts { src: Side::new(src, min_luma, max_luma), dst: Side::new(dst, min_luma, max_luma) }
    }

    fn softclip(value: f32, source: f32, target: f32) -> f32 {
        const J: f32 = 0.7;
        if target == 0.0 {
            return 0.0;
        }
        let peak = source / target;
        let x = (value / target).min(peak);
        if x <= J || peak <= 1.0 {
            return value;
        }
        let a = -J * J * (peak - 1.0) / (J * J - 2.0 * J + peak);
        let b = (J * J - 2.0 * J * peak + peak) / (peak - 1.0).max(1e-6);
        let scale = (b * b + 2.0 * b * J + J * J) / (b - a);
        scale * (x + a) / (x + b) * target
    }

    /// One IPT colour through the map, as the shader's table holds it (I and C clamped to its range).
    fn perceptual(&self, ipt: [f32; 3]) -> [f32; 3] {
        let (src, dst) = (&self.src, &self.dst);
        let i = ipt[0].clamp(dst.min_luma, dst.max_luma);
        let c = (ipt[1] * ipt[1] + ipt[2] * ipt[2]).sqrt().min(0.5);
        let h = ipt[2].atan2(ipt[1]);
        let mut ipt = ich2ipt(i, c, h);
        let (sp, dp) = (src.peak(h), dst.peak(h));
        let mapped = dst.rgb2ipt(src.ipt2rgb(ipt));
        let max_c = sp[1].max(dp[1]);
        let k = smoothstep(0.3, 1.0, c / max_c) * 0.8;
        ipt = [0, 1, 2].map(|n| mix(ipt[n], mapped[n], k));
        // Fold over-range channels within the source gamut's extent at this hue.
        let speak = dst.ipt2rgb(ich2ipt(sp[0], sp[1], h));
        let mut rgb = dst.ipt2rgb(ipt);
        let mx = rgb[0].max(rgb[1]).max(rgb[2]);
        let mn = rgb[0].min(rgb[1]).min(rgb[2]);
        let sat = 1.0 - mn.max(0.0) / mx.max(1e-6);
        let ext = speak[0].max(speak[1]).max(speak[2]).max(mx);
        rgb = rgb.map(|v| mix(v, Self::softclip(v, ext, dst.max_rgb), sat).clamp(dst.min_rgb, dst.max_rgb));
        let out = dst.rgb2ipt(rgb);
        // The table stores P and T as 16-bit unsigned around 0.5.
        [out[0], out[1].clamp(-0.5, 0.5), out[2].clamp(-0.5, 0.5)]
    }
}

// ---- the table ----------------------------------------------------------------------------------------

/// Nodes per axis over the cell's 8-bit codes: every fifth code (0, 5, …, 255), so the cell's own codes
/// on the nodes are exact and the rest interpolated (measured in the tests against the model).
const STEP: usize = 5;
const N: usize = 255 / STEP + 1;
/// Slots of the memo of the model's answers (8 bytes each).
const MEMO: usize = 1 << 16;

/// The model baked over 8-bit PQ codes, 10-bit codes out; tetrahedral interpolation between nodes, except in
/// the cubes the interpolation does not follow (a channel clipping, the gamut map's fold): there the model
/// itself, per pixel.
pub struct Lut {
    noop: bool,
    model: Model,
    /// N³ entries of R, G, B in 10-bit code units (×1, as f32 for the interpolation), red fastest.
    nodes: Vec<[f32; 3]>,
    /// (N-1)³ cubes: whether to ask the model rather than interpolate.
    rough: Vec<bool>,
    /// The model's answers in those cubes, by colour: `MEMO` slots of (1 << 63 | code << 32 | 10-bit RGB),
    /// shared by the workers without a lock (a lost write only costs the model again).
    memo: Vec<std::sync::atomic::AtomicU64>,
    /// How long the table took to make, ms.
    pub built_ms: f64,
}

impl Lut {
    pub fn new(params: Params) -> Lut {
        let t0 = std::time::Instant::now();
        let model = Model::new(&params);
        let noop = model.is_noop();
        let mut lut = Lut { noop, model, nodes: Vec::new(), rough: Vec::new(), memo: Vec::new(), built_ms: 0.0 };
        if !noop {
            // Planes of blue over the machine's threads.
            let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 16);
            let planes = |n: usize, f: &(dyn Fn(usize) -> Vec<[f32; 3]> + Sync)| -> Vec<[f32; 3]> {
                let mut out = vec![Vec::new(); n];
                std::thread::scope(|sc| {
                    for (t, chunk) in out.chunks_mut(n.div_ceil(threads)).enumerate() {
                        let first = t * n.div_ceil(threads);
                        sc.spawn(move || chunk.iter_mut().enumerate().for_each(|(k, o)| *o = f(first + k)));
                    }
                });
                out.concat()
            };
            let m = &lut.model;
            lut.nodes = planes(N, &|b| {
                let mut v = Vec::with_capacity(N * N);
                for g in 0..N {
                    for r in 0..N {
                        v.push(m.map([r, g, b].map(|c| (c * STEP) as f32 / 255.0)).map(|x| x * 1023.0));
                    }
                }
                v
            });
            // A cube is rough when the interpolation misses the model by more than two codes at any of three
            // points inside it.
            let probes = [[2, 2, 2], [1, 3, 4], [4, 1, 1]];
            let lr = &lut;
            let flags = planes(N - 1, &|b| {
                let mut v = Vec::with_capacity((N - 1) * (N - 1));
                for g in 0..N - 1 {
                    for r in 0..N - 1 {
                        let rough = probes.iter().any(|o| {
                            let c = [r * STEP + o[0], g * STEP + o[1], b * STEP + o[2]].map(|x| x as u8);
                            let want = m.map(c.map(|x| x as f32 / 255.0)).map(|x| x * 1023.0);
                            let got = lr.interpolate(c);
                            (0..3).any(|i| (got[i] as f32 - want[i]).abs() > 4.0)
                        });
                        v.push([rough as u8 as f32, 0.0, 0.0]);
                    }
                }
                v
            });
            lut.rough = flags.iter().map(|f| f[0] > 0.0).collect();
            lut.memo = (0..MEMO).map(|_| std::sync::atomic::AtomicU64::new(0)).collect();
        }
        lut.built_ms = t0.elapsed().as_secs_f64() * 1e3;
        lut
    }

    /// The share of the cubes the model answers for.
    pub fn rough_share(&self) -> f64 {
        self.rough.iter().filter(|r| **r).count() as f64 / self.rough.len().max(1) as f64
    }

    pub fn is_noop(&self) -> bool {
        self.noop
    }

    /// One pixel's 8-bit codes → 10-bit codes.
    #[inline]
    pub fn map8(&self, c: [u8; 3]) -> [u32; 3] {
        let cube = |v: u8| (v as usize / STEP).min(N - 2);
        if self.rough[(cube(c[2]) * (N - 1) + cube(c[1])) * (N - 1) + cube(c[0])] {
            use std::sync::atomic::Ordering::Relaxed;
            let code = (c[0] as u64) | (c[1] as u64) << 8 | (c[2] as u64) << 16;
            let slot = &self.memo[(code.wrapping_mul(0x9E37_79B1) >> 8) as usize % MEMO];
            let v = slot.load(Relaxed);
            if v >> 32 == (1 << 31) | code {
                return [v as u32 & 1023, (v >> 10) as u32 & 1023, (v >> 20) as u32 & 1023];
            }
            let out = self.model.map(c.map(|v| v as f32 / 255.0)).map(|v| (v * 1023.0).round().clamp(0.0, 1023.0) as u32);
            slot.store(((1 << 31) | code) << 32 | (out[2] << 20 | out[1] << 10 | out[0]) as u64, Relaxed);
            return out;
        }
        self.interpolate(c)
    }

    fn interpolate(&self, c: [u8; 3]) -> [u32; 3] {
        let at = |i: usize, s: usize| c[i] as usize / s;
        let (i0, f) = ([at(0, STEP), at(1, STEP), at(2, STEP)], [0, 1, 2].map(|i| (c[i] as usize % STEP) as f32 / STEP as f32));
        let i1 = i0.map(|v| (v + 1).min(N - 1));
        let node = |r: usize, g: usize, b: usize| &self.nodes[(b * N + g) * N + r];
        let (r0, g0, b0, r1, g1, b1) = (i0[0], i0[1], i0[2], i1[0], i1[1], i1[2]);
        let c000 = node(r0, g0, b0);
        let c111 = node(r1, g1, b1);
        let [fr, fg, fb] = f;
        // Tetrahedral: the six tetrahedra of the cube, by the order of the fractions.
        let (a, wa, bb, wb) = if fr >= fg {
            if fg >= fb {
                (node(r1, g0, b0), fr - fg, node(r1, g1, b0), fg - fb)
            } else if fr >= fb {
                (node(r1, g0, b0), fr - fb, node(r1, g0, b1), fb - fg)
            } else {
                (node(r0, g0, b1), fb - fr, node(r1, g0, b1), fr - fg)
            }
        } else if fb >= fg {
            (node(r0, g0, b1), fb - fg, node(r0, g1, b1), fg - fr)
        } else if fb >= fr {
            (node(r0, g1, b0), fg - fb, node(r0, g1, b1), fb - fr)
        } else {
            (node(r0, g1, b0), fg - fr, node(r1, g1, b0), fr - fb)
        };
        let w0 = 1.0 - fr.max(fg).max(fb);
        let w3 = fr.min(fg).min(fb);
        [0, 1, 2].map(|i| (c000[i] * w0 + a[i] * wa + bb[i] * wb + c111[i] * w3).round().clamp(0.0, 1023.0) as u32)
    }

    /// R10G10B10A2 words (red in the low ten bits, from 8-bit codes: thumbs.rs `pq_cell_words`), in place.
    pub fn map_words(&self, words: &mut [u32]) {
        if self.noop {
            return;
        }
        for w in words.iter_mut() {
            let c = [*w & 1023, (*w >> 10) & 1023, (*w >> 20) & 1023].map(|v| (v >> 2) as u8);
            let [r, g, b] = self.map8(c);
            *w = (*w & (3 << 30)) | (b << 20) | (g << 10) | r;
        }
    }
}

// ---- the state ----------------------------------------------------------------------------------------

/// What playback's mpv maps the playing file with, read from it (mpv.rs, its control thread, every half
/// second): the file's metadata as mpv has it (`video-params`), the target mpv draws for
/// (`video-target-params`, which the render API leaves unavailable, else the `target-peak` and
/// `target-contrast` options, else `display_peak`), and the options. `None`: not a PQ file, or not drawn as PQ.
pub fn read_params(text: &dyn Fn(&str) -> Option<String>, num: &dyn Fn(&str, f64) -> f64, flag: &dyn Fn(&str) -> bool, display_peak: f64) -> Option<Params> {
    if text("video-params/gamma").as_deref() != Some("pq") || text("video-target-params/gamma").is_some_and(|g| g != "pq") || text("target-trc").as_deref() != Some("pq") {
        return None;
    }
    let f = |k: &str, or: f64| num(k, or) as f32;
    let v = |k: &str| f(&format!("video-params/{k}"), 0.0);
    let mastering = (v("prim-red-x") > 0.0).then(|| {
        ["red", "green", "blue", "white"].map(|c| [v(&format!("prim-{c}-x")), v(&format!("prim-{c}-y"))])
    });
    let option = |k: &str| text(k).and_then(|v| v.parse::<f32>().ok()).filter(|v| *v > 0.0);
    let target_max = Some(f("video-target-params/max-luma", 0.0)).filter(|v| *v > 0.0).or_else(|| option("target-peak")).unwrap_or(display_peak as f32);
    // `apply_target_contrast`: a number is peak / contrast, `auto` leaves the black unknown (0).
    let target_min = Some(f("video-target-params/min-luma", 0.0)).filter(|v| *v > 0.0).or_else(|| option("target-contrast").map(|c| target_max / c)).unwrap_or(0.0);
    Some(Params {
        max_luma: v("max-luma"),
        min_luma: v("min-luma"),
        max_cll: v("max-cll"),
        scene_max: [v("scene-max-r"), v("scene-max-g"), v("scene-max-b")],
        dynamic: v("scene-avg") > 0.0 || v("max-pq-y") > 0.0 || text("hdr-compute-peak").is_some_and(|c| c != "no"),
        mastering,
        target_max,
        target_min,
        curve: text("tone-mapping").unwrap_or_else(|| "auto".into()),
        film_strength: f("hdr-film-strength", 0.3),
        contrast_recovery: f("hdr-contrast-recovery", 0.0),
        inverse: flag("inverse-tone-mapping"),
        gamut_mode: text("gamut-mapping-mode").unwrap_or_else(|| "auto".into()),
        target_gamut: text("target-gamut").is_some_and(|g| !g.is_empty() && g != "auto"),
        knee_adaptation: f("tone-mapping-knee-adaptation", 0.4),
        knee_minimum: f("tone-mapping-knee-minimum", 0.1),
        knee_maximum: f("tone-mapping-knee-maximum", 0.8),
        knee_default: f("tone-mapping-knee-default", 0.4),
        slope_tuning: f("tone-mapping-slope-tuning", 1.5),
        slope_offset: f("tone-mapping-slope-offset", 0.2),
        spline_contrast: f("tone-mapping-spline-contrast", 0.5),
    })
}

/// The playing file, its parameters and the table made for them (`OnceLock`: built once, by the thread
/// `set_params` starts or by the first cell that cannot wait for it, whichever comes first).
struct State {
    path: String,
    params: Option<Params>,
    lut: Option<Arc<std::sync::OnceLock<Arc<Lut>>>>,
}

fn state() -> &'static Mutex<State> {
    static S: Mutex<State> = Mutex::new(State { path: String::new(), params: None, lut: None });
    &S
}

/// A path as the page and mpv may spell it.
fn same_file(a: &str, b: &str) -> bool {
    let n = |p: &str| p.replace('\\', "/").to_lowercase();
    n(a) == n(b)
}

/// From playback's control thread: the file playing and what mpv maps it with. A change starts a new table.
pub fn set_params(path: String, p: Option<Params>) {
    let mut s = state().lock().unwrap();
    if s.params == p && s.path == path {
        return;
    }
    if let Some(p) = &p {
        let m = Model::new(p);
        let (src, dst) = m.peaks();
        eprintln!(
            "[fpui preview] cell tone map: {} (curve {src:.0} -> {dst:.0} nits; source max-luma {:.0} min-luma {:.4} max-cll {:.0} scene-max {:?}, mastering {}, target max {:.0} min {:.4}, tone-mapping {}, film {}, contrast recovery {}, gamut {}{})",
            if m.is_noop() { "none" } else if m.gamut.is_some() { "as mpv's, with its gamut map" } else { "as mpv's" },
            p.max_luma,
            p.min_luma,
            p.max_cll,
            p.scene_max,
            p.mastering.map_or("as the container".to_string(), |m| format!("{m:?}")),
            p.target_max,
            p.target_min,
            p.curve,
            p.film_strength,
            p.contrast_recovery,
            p.gamut_mode,
            p.unsupported().map_or(String::new(), |u| format!("; NOT reproduced: {u}, the cells stay unmapped")),
        );
    } else if s.params.is_some() {
        eprintln!("[fpui preview] cell tone map: none (not a PQ file drawn as PQ)");
    }
    s.path = path;
    s.params = p.clone();
    s.lut = None;
    if let Some(p) = p.filter(|p| p.unsupported().is_none()) {
        let cell = Arc::new(std::sync::OnceLock::new());
        s.lut = Some(cell.clone());
        let _ = std::thread::Builder::new().name("cell-tonemap".into()).spawn(move || {
            let lut = cell.get_or_init(|| Arc::new(Lut::new(p)));
            eprintln!("[fpui preview] cell tone map: table made in {:.1} ms, {:.1} % of it the model's", lut.built_ms, lut.rough_share() * 100.0);
        });
    }
}

/// The table for `path` when it is the playing file and mpv maps it; `None`: its cells go as they are.
pub fn for_path(path: &str) -> Option<Arc<Lut>> {
    let (cell, params) = {
        let s = state().lock().unwrap();
        if !same_file(&s.path, path) {
            return None;
        }
        (s.lut.clone()?, s.params.clone()?)
    };
    Some(cell.get_or_init(|| Arc::new(Lut::new(params))).clone()).filter(|l| !l.is_noop())
}

/// `FPUI_PREVIEW_DUMP=<dir>`: a tone-mapped cell as the layer was given it, a 16-bit PNG there (beside the
/// cell's JPEG, thumbs.rs `dump_pq_cell`, and the core's frames, preview.rs `dump`).
pub fn dump_words(words: &[u32], (w, h): (u32, u32), name: &str) {
    let Some(dir) = std::env::var_os("FPUI_PREVIEW_DUMP") else { return };
    let px: Vec<u16> = words.iter().flat_map(|w| [*w & 1023, (*w >> 10) & 1023, (*w >> 20) & 1023].map(|v| (v << 6 | v >> 4) as u16)).collect();
    if let Some(img) = image::ImageBuffer::<image::Rgb<u16>, _>::from_raw(w, h, px) {
        let _ = img.save(std::path::Path::new(&dir).join(name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DISPLAY: f32 = 1038.0;

    fn nits_of(pq: [f32; 3]) -> f32 {
        // BT.2020 luminance.
        let l = pq.map(|v| eotf(v) * 10_000.0);
        0.2627 * l[0] + 0.6780 * l[1] + 0.0593 * l[2]
    }

    /// The grey ramp of a 4000-nit master on this display, against the exact frame mpv drew (logs of the
    /// previous run, compare-pb: what the preview core wrote, read back): within 3 %.
    #[test]
    fn grey_of_a_4000_nit_master_as_mpv_draws_it() {
        let m = Model::new(&Params::hdr10(4000.0, 0.0001, 4000.0, None, DISPLAY));
        assert!(!m.is_noop());
        for (src, mpv) in [(100.0, 69.3), (203.0, 128.0), (400.0, 218.0), (600.0, 294.0), (800.0, 366.0), (1000.0, 424.0), (1500.0, 567.0), (2000.0, 680.0), (3000.0, 875.0), (4000.0, 1047.0)] {
            let v = nits_to_pq(src);
            let got = nits_of(m.map([v; 3]));
            println!("grey {src}: {got:.1} (mpv {mpv})");
            assert!((got / mpv - 1.0).abs() < 0.03, "grey {src}: {got} against {mpv}");
        }
    }

    /// A master within the display's peak: the greys from 1 nit to its peak stay within two 10-bit codes (mpv's
    /// curve is not quite a no-op there, since the source's black is not the display's).
    #[test]
    fn a_1000_nit_master_keeps_its_greys() {
        let lut = Lut::new(Params::hdr10(1000.0, 0.0001, 1000.0, None, DISPLAY));
        assert!(!lut.is_noop());
        // The most a grey moves is two codes at 975 nits, where the curve already bends toward the display's
        // 1038: mpv's exact frame moves the same way.
        let mut worst = 0;
        for code in 0..=255u8 {
            let nits = pq_to_nits(code as f32 / 255.0);
            if !(1.0..=1000.0).contains(&nits) {
                continue;
            }
            let want = ((code as u32) << 2) | ((code as u32) >> 6);
            let got = lut.map8([code; 3]);
            let d = got.iter().map(|g| g.abs_diff(want)).max().unwrap();
            if d > 1 {
                println!("grey code {code} ({nits:.1} nits): {got:?} against {want}");
            }
            worst = d.max(worst);
        }
        println!("worst grey: {worst} 10-bit codes");
        assert!(worst <= 2);
    }

    /// The table against the model it samples, over random codes: the error in 10-bit codes.
    #[test]
    fn the_table_follows_the_model() {
        for (master, prim) in [(4000.0, None), (1000.0, Some(P3))] {
            let p = Params::hdr10(master, 0.0001, master, prim, DISPLAY);
            let (lut, m) = (Lut::new(p.clone()), Model::new(&p));
            let mut seed = 12345u32;
            let mut rnd = || {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                (seed % 256) as u8
            };
            let n = 100_000;
            let mut errs: Vec<f32> = Vec::with_capacity(3 * n);
            for _ in 0..n {
                let c = [rnd(), rnd(), rnd()];
                let want = m.map(c.map(|v| v as f32 / 255.0)).map(|v| v * 1023.0);
                let got = lut.map8(c);
                errs.extend((0..3).map(|i| (got[i] as f32 - want[i]).abs()));
            }
            errs.sort_by(f32::total_cmp);
            let q = |p: f64| errs[((errs.len() - 1) as f64 * p) as usize];
            let mean = errs.iter().sum::<f32>() / errs.len() as f32;
            println!("master {master}: table made in {:.1} ms; error mean {mean:.3}, p99 {:.2}, p99.9 {:.2}, worst {:.2} 10-bit codes", lut.built_ms, q(0.99), q(0.999), q(1.0));
            assert!(mean < 0.5 && q(0.99) < 4.0);
        }
    }

    const P3: Prim = [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06], [0.3127, 0.329]];

    /// The colour bars of a P3-mastered 1000-nit test film far above its metadata (the 4K bench film), the
    /// cell's light against the exact frame mpv drew there (RGB nits, BT.2020): luminance within 5 %.
    #[test]
    fn colour_bars_of_a_p3_master_as_mpv_draws_them() {
        let m = Model::new(&Params::hdr10(1000.0, 0.0001, 1000.0, Some(P3), DISPLAY));
        let bars: [([f32; 3], [f32; 3]); 6] = [
            ([9437.0, 0.0, 0.0], [821.0, 277.0, 32.0]),
            ([0.0, 3054.0, 0.0], [205.0, 949.0, 21.0]),
            ([9165.0, 4385.0, 0.0], [890.0, 656.0, 129.0]),
            ([0.0, 0.0, 9381.0], [116.0, 345.0, 983.0]),
            ([8900.0, 0.0, 9651.0], [836.0, 248.0, 927.0]),
            ([242.0, 6066.0, 9084.0], [283.0, 779.0, 972.0]),
        ];
        let lum = |c: [f32; 3]| 0.2627 * c[0] + 0.6780 * c[1] + 0.0593 * c[2];
        for (src, mpv) in bars {
            let got = m.map(src.map(nits_to_pq)).map(pq_to_nits);
            println!("{src:?}: {got:.0?} (mpv {mpv:?})");
            assert!((lum(got) / lum(mpv) - 1.0).abs() < 0.05, "{src:?}: {got:?} against {mpv:?}");
        }
    }
}

/// Off-line check against mpv's own pictures: `FP_TM_IN` (JPEG cells, comma-separated) through the table
/// for `FP_TM_MASTER`/`FP_TM_MIN`/`FP_TM_CLL` nits, `FP_TM_PRIM` (8 numbers) and `FP_TM_PEAK`, written to
/// `FP_TM_OUT` as 16-bit PNGs of the same name.
#[cfg(test)]
mod offline {
    use super::*;
    #[test]
    #[ignore]
    fn map_dumps() {
        let num = |k: &str, or: f32| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(or);
        let prim = std::env::var("FP_TM_PRIM").ok().map(|v| {
            let n: Vec<f32> = v.split(',').map(|x| x.parse().unwrap()).collect();
            [[n[0], n[1]], [n[2], n[3]], [n[4], n[5]], [n[6], n[7]]]
        });
        let p = Params::hdr10(num("FP_TM_MASTER", 1000.0), num("FP_TM_MIN", 0.0001), num("FP_TM_CLL", 0.0), prim, num("FP_TM_PEAK", 1038.0));
        let exact = std::env::var_os("FP_TM_EXACT").is_some().then(|| Model::new(&p));
        let lut = Lut::new(p.clone());
        println!("table {:.1} ms, noop {}, rough cubes {:.1} %", lut.built_ms, lut.is_noop(), lut.rough_share() * 100.0);
        let out = std::path::PathBuf::from(std::env::var("FP_TM_OUT").unwrap());
        for f in std::env::var("FP_TM_IN").unwrap().split(',') {
            let img = image::open(f).unwrap().into_rgb8();
            let t = std::time::Instant::now();
            let mut px: Vec<u16> = Vec::with_capacity((img.width() * img.height() * 3) as usize);
            for p in img.pixels() {
                let w = if let Some(m) = &exact { m.map(p.0.map(|v| v as f32 / 255.0)).map(|v| (v * 1023.0).round() as u32) } else if lut.is_noop() { p.0.map(|v| ((v as u32) << 2) | ((v as u32) >> 6)) } else { lut.map8(p.0) };
                px.extend(w.map(|v| (v << 6 | v >> 4) as u16));
            }
            println!("{f}: {}x{} in {:.2} ms", img.width(), img.height(), t.elapsed().as_secs_f64() * 1e3);
            if !lut.is_noop() {
                let m = Model::new(&p);
                let mut errs: Vec<u32> = img.pixels().flat_map(|p| {
                    let want = m.map(p.0.map(|v| v as f32 / 255.0)).map(|v| (v * 1023.0).round() as u32);
                    let got = lut.map8(p.0);
                    (0..3).map(move |i| got[i].abs_diff(want[i]))
                }).collect();
                errs.sort();
                let q = |p: f64| errs[((errs.len() - 1) as f64 * p) as usize];
                let cube = |v: u8| (v as usize / STEP).min(N - 2);
                let rough = img.pixels().filter(|p| lut.rough[(cube(p.0[2]) * (N - 1) + cube(p.0[1])) * (N - 1) + cube(p.0[0])]).count();
                let distinct: std::collections::HashSet<[u8; 3]> = img.pixels().map(|p| p.0).collect();
                println!("   pixels in rough cubes {:.1} %, distinct colours {}", rough as f64 * 100.0 / (img.width() * img.height()) as f64, distinct.len());
                println!("   table against the model: p50 {} p99 {} p99.9 {} worst {} 10-bit codes", q(0.5), q(0.99), q(0.999), q(1.0));
            }
            let buf = image::ImageBuffer::<image::Rgb<u16>, _>::from_raw(img.width(), img.height(), px).unwrap();
            let name = std::path::Path::new(f).file_stem().unwrap().to_string_lossy().to_string();
            buf.save(out.join(format!("{name}.png"))).unwrap();
        }
    }
}
