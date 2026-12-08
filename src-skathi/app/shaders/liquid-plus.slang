import sk;
import sk.color;
import sk.tone;

// The glass control bar (Overrides.svelte's `--shading`), clear liquid glass with local darkening.
//
// An inward-refracting rim over a lightly blurred, otherwise clear panel (C1+, glass8), with what keeps
// the bar's white controls readable over a bright picture: the panel darkens where the picture under
// it is bright. The bar's own painting (controls, the seekbar's hover preview above it) paints over the
// effect as usual: an `[SkContent]` effect would draw the subtree only inside its own quad, which cut the
// preview off at the bar's top edge.
//
// Since 2026-11-26 (glass-shader-v2..v8 comparisons, the user's pick "N8r0"):
//   * mode: how the bar darkens — 0 multiply in sRGB (the old look: yellow turned olive), 1 OKLab
//     lightness only, 2 a neutral smoke, 3 OKLab lightness with yellows turned toward gold (default);
//   * wide: the brightness field from twice the radius, nine taps and an eased curve;
//   * levelMax: the darkening eased toward one level for the whole bar from its brightest region;
//   * isolate: whether a lone bright feature (about 10 px up to two controls across) keeps a darkening
//     of its own on top of that level: 0 no, 1 as it was until 2026-11-28, decided by single
//     taps (holes in subtitles), 2 decided by the blurred picture (default);
//   * edgeAware: the field as a bilateral average, so a bright area does not darken its darker
//     neighbour and its own darkening does not fade before a dark one (the darkening sat up to 47 px
//     off a colour edge, measured);
//   * content*: the video's picture on screen; glass over the letterbox/pillarbox bars does not bend
//     in the picture's rows (a coloured line along the rim over the black bars). The page sets it
//     from mpv's margins (sk-port/glass-content.ts).
// The first twelve parameters are the original liquid-plus's, in the same order and meaning.
[SkEffect("liquid-plus")]
[SkDoc("clear liquid glass with local darkening")]
[SkBackdrop]
struct LiquidPlus : IEffect
{
    [SkLength] [SkBackdropReach] [SkDefault("40")] [SkRange(0.0, 96.0)]
    float depth;

    [SkLength] [SkDefault("14")] [SkRange(1.0, 128.0)]
    float bevel;

    [SkDefault("0.08")] [SkRange(0.0, 0.5)]
    float dispersion;

    [SkLength] [SkDefault("3")] [SkRange(0.0, 16.0)]
    float edgeBlur;

    [SkDefault("0.6")] [SkRange(0.0, 2.0)]
    float specular;

    [SkLength] [SkDefault("1.25")] [SkRange(0.0, 16.0)]
    float blur;

    [SkDefault("0.5")] [SkRange(0.0, 1.0)]
    float localDark;

    [SkLength] [SkBackdropRadius] [SkDefault("24")] [SkRange(1.0, 96.0)]
    float localRadius;

    [SkDefault("1.25")] [SkRange(0.0, 3.0)]
    float saturation;

    [SkDefault("0.25")] [SkRange(0.0, 1.0)]
    float rimDark;

    [SkDefault("0")] [SkRange(0.0, 1.0)]
    float smoke;

    [SkDefault("0")] [SkRange(0.0, 1.0)]
    float spread;

    // 0 multiply (liquid-plus), 1 OKLab lightness, 2 neutral smoke, 3 OKLab lightness with yellows
    // turned toward gold.
    [SkDefault("0")] [SkRange(0.0, 3.0)]
    float mode;

    [SkDefault("0")] [SkRange(0.0, 1.0)]
    float wide;

    [SkDefault("0")] [SkRange(0.0, 1.0)]
    float levelMax;

    // An edge-aware brightness field (0: as liquid-plus). The picture's own luminance under the
    // pixel weights each tap of the field, so a bright column does not darken its darker
    // neighbour (the darkening spilled ~80 device px onto the green bar and faded ~45 px before the
    // blue one, measured), and texture still averages out within a region.
    [SkDefault("0")] [SkRange(0.0, 1.0)]
    float edgeAware;

    // The video's picture on screen, in this element's coordinates (lengths from its top-left
    // corner; the page sets them from mpv's margins). A pixel of the glass outside it, over the
    // letterbox or pillarbox bars, does not bend light in from the picture: its refracted samples
    // stay on the bars' side. Inside it nothing changes. The defaults are far outside any element.
    [SkLength] [SkDefault("-100000")] [SkRange(-100000.0, 100000.0)]
    float contentLeft;

    [SkLength] [SkDefault("-100000")] [SkRange(-100000.0, 100000.0)]
    float contentTop;

    [SkLength] [SkDefault("100000")] [SkRange(-100000.0, 100000.0)]
    float contentRight;

    [SkLength] [SkDefault("100000")] [SkRange(-100000.0, 100000.0)]
    float contentBottom;

    // A lone bright feature's own darkening. A bright blob with nothing as bright r0/2 and r0 away
    // is darkened as its own brightness asks, not as the bar's level does: a white speck behind a
    // control on a dark picture then leaves the control readable (5.6:1 against 2.6:1, computed).
    //   0: off. The bar's level alone.
    //   1: as it was until 2026-11-28. "Nothing as bright" is 16 single taps, which hit or miss the
    //      other strokes of a line of text by chance, so the answer flips between neighbouring pixels
    //      of one glyph: white subtitles under the bar get dark holes (12-15 % of a glyph's pixels,
    //      computed), bright patches of a picture dark flecks.
    //   2: "nothing as bright" asked of the blurred picture instead: the feature brighter than the
    //      blur r0 away in all eight directions, those directions alike, and the blur under it well
    //      below it. The blur changes slowly, so neighbouring pixels of a glyph get one answer: a line
    //      of text is left alone (it runs on to both sides), a lone word or blob is dimmed evenly.
    [SkDefault("2")] [SkRange(0.0, 2.0)]
    float isolate;

    // Skathi's quality tier (Overrides.svelte, `effect-quality: auto`): 0 full, 1 reduced (fair CPU pressure,
    // the system's energy saving, or on battery), 2 minimal (serious or critical pressure). Full is the bar as
    // it was drawn before the slot existed, the same code; the lower tiers read fewer taps of the three loops
    // (the edge-aware field 16 -> 8 -> 4, the bar's level 9 -> 4, the ring 16 -> 8 -> 4), with the same
    // weights in total, so the look stays the same and only gets coarser.
    [SkQuality] float quality;

    float4 bd(EffectInput input, float2 px)
    {
        float2 m = 3.0 / sk_viewport_size;
        return input.rawBackdropAt(clamp(input.pxToUv(px), m, 1.0 - m));
    }

    float4 soft(EffectInput input, float2 px)
    {
        float2 m = 3.0 / sk_viewport_size;
        return input.backdropAt(clamp(input.pxToUv(px), m, 1.0 - m));
    }

    // Brightness around a pixel to the darkening's strength: liquid-plus's curve, or eased and wider
    // when `wide`.
    float curve(float v)
    {
        float b = lerp(smoothstep(0.35, 0.95, v), smoothstep(0.2, 1.0, v), wide);
        return lerp(b, b * b * (3.0 - 2.0 * b), wide);
    }

    // Luminance of a premultiplied backdrop sample.
    float lum(float4 c)
    {
        return luminance709(c.rgb / max(c.a, 1e-4));
    }

    // OKLab from sRGB-encoded colour, with the direct linear-sRGB -> LMS matrix (Ottosson's). Skathi's
    // `convert<Srgb, Oklab>` goes through XYZ with its own matrices and powers, which moved up to 2 of 255
    // levels on ~0.15 % of the bar's pixels (measured), so the bar keeps its own pair.
    float3 toOklab(float3 srgb)
    {
        float3 c = Srgb.decode(srgb);
        float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
        float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
        float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
        l = pow(max(l, 0.0), 1.0 / 3.0);
        m = pow(max(m, 0.0), 1.0 / 3.0);
        s = pow(max(s, 0.0), 1.0 / 3.0);
        return float3(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
                      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
                      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
    }

    float3 fromOklab(float3 lab)
    {
        float l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
        float m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
        float s = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
        l = l * l * l;
        m = m * m * m;
        s = s * s * s;
        float3 c = float3(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                          -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                          -0.0041960863 * l - 0.7034186147 * m + 1.7076926071 * s);
        return saturate(Srgb.encode(c));
    }

    // A refracted sample position `q` for the glass pixel `p`: when `p` lies outside the picture's
    // rectangle (over the bars), `q` is kept on the same side of each edge `p` is beyond, `margin`
    // away from it, so the bars' glass never shows the picture's rows. Inside: `q` as it is.
    float2 stayOut(float2 p, float2 q, float margin)
    {
        if (p.y > contentBottom) q.y = max(q.y, contentBottom + margin);
        if (p.y < contentTop) q.y = min(q.y, contentTop - margin);
        if (p.x > contentRight) q.x = max(q.x, contentRight + margin);
        if (p.x < contentLeft) q.x = min(q.x, contentLeft - margin);
        return q;
    }

    float4 shade(EffectInput input)
    {
        float2 gradient = float2(ddx(input.sd), ddy(input.sd));
        float2 normal = gradient / max(length(gradient), 1e-4);

        // Where the glass takes the picture from: the pixel itself in the bar's interior, up to `depth`
        // inward of it in the rim. Worked out before the brightness field, which is read around it.
        float edge = 1.0 - saturate(-input.sd / max(bevel, 1.0));
        float e = min(edge, 0.97);
        float bend = saturate((e / sqrt(1.0 - e * e)) / 2.0);
        float2 shift = -normal * depth * bend;
        float r = max(blur, edgeBlur * edge);
        float2 at = stayOut(input.px, input.px + shift, r + 1.0);

        // The centre tap as it is, before the ring: what the dispersion's split is taken against, and
        // the luminance the edge-aware field is weighted by.
        float4 c0 = bd(input, at);

        // The picture's brightness around this pixel, from the blurred picture.
        float r0 = localRadius * (1.0 + wide);
        float s0 = lum(soft(input, input.px));
        float4 sAxis = float4(lum(soft(input, input.px + float2(r0, 0.0))),
                              lum(soft(input, input.px - float2(r0, 0.0))),
                              lum(soft(input, input.px + float2(0.0, r0))),
                              lum(soft(input, input.px - float2(0.0, r0))));
        float around = s0 * 0.4 + dot(sAxis, float4(0.15));
        // The blurred picture's range r0 away, for `isolate` 2.
        float sMax = max(max(sAxis.x, sAxis.y), max(sAxis.z, sAxis.w));
        float sMin = min(min(sAxis.x, sAxis.y), min(sAxis.z, sAxis.w));
        if (wide > 0.0)
        {
            float4 sDiag = float4(lum(soft(input, input.px + float2(r0, r0) * 0.7071)),
                                  lum(soft(input, input.px + float2(-r0, r0) * 0.7071)),
                                  lum(soft(input, input.px + float2(r0, -r0) * 0.7071)),
                                  lum(soft(input, input.px + float2(-r0, -r0) * 0.7071)));
            around = lerp(around, around * 0.6 + dot(sDiag, float4(0.1)), wide);
            sMax = max(sMax, max(max(sDiag.x, sDiag.y), max(sDiag.z, sDiag.w)));
            sMin = min(sMin, min(min(sDiag.x, sDiag.y), min(sDiag.z, sDiag.w)));
        }
        // How isolated a bright feature this pixel lies in (0..1); `isolate` above.
        float isolated = 0.0;
        float lf = 0.0;
        float ringTop = 0.0;
        float peak = 0.0;
        if (edgeAware > 0.0)
        {
            // Taps of the picture weighted by how close their luminance is to the centre's: a bilateral
            // average. Centred on `at`, the picture this pixel shows, not on the pixel: in the rim the two
            // are up to `depth` apart, and a field read under the pixel stencilled what lies under the rim
            // (the glyphs of a subtitle line, darker or lighter than their surroundings) onto the
            // refracted picture drawn there.
            float lc = lum(c0);
            float sum = lc;
            float wsum = 1.0;
            float nearMax = 0.0;
            float farMax = 0.0;

            // `[loop]` here and below, not `[unroll]`: only the HLSL differs (Metal and WGSL are the same text), and
            // FXC builds the loops in 659 ms where unrolled took 1586, on the bar's first frame (KNOWN-ISSUES 100).
            if (quality < 0.5)
            {
                [loop] for (int k = 0; k < 16; k++)
                {
                    float t = k * 0.392699 + 0.19635;
                    float rr = (k % 2 == 0) ? r0 : r0 * 0.5;
                    float v = lum(bd(input, at + float2(cos(t), sin(t)) * rr));
                    float d = (v - lc) / 0.12;
                    float wt = exp(-d * d);
                    sum += v * wt;
                    wsum += wt;
                    if (k % 2 == 1) nearMax = max(nearMax, v); else farMax = max(farMax, v);
                }
            }
            else
            {
                // The same two rings, every second (reduced) or fourth (minimal) angle of them.
                int n = quality < 1.5 ? 8 : 4;
                float step = 6.283185 / n;
                [loop] for (int k = 0; k < n; k++)
                {
                    float t = k * step + 0.19635;
                    float rr = (k % 2 == 0) ? r0 : r0 * 0.5;
                    float v = lum(bd(input, at + float2(cos(t), sin(t)) * rr));
                    float d = (v - lc) / 0.12;
                    float wt = exp(-d * d);
                    sum += v * wt;
                    wsum += wt;
                    if (k % 2 == 1) nearMax = max(nearMax, v); else farMax = max(farMax, v);
                }
            }
            around = lerp(around, sum / wsum, edgeAware);
            if (isolate > 0.5)
            {
                // The second use of these taps, off by default: a bright feature with no tap as bright at
                // r0/2 and r0 counts as isolated and takes its own, stronger darkening (down to half its
                // lightness). Single taps hit or miss thin bright shapes by chance, so the weight flips
                // between neighbouring pixels of one feature: white subtitles under the bar came out with
                // holes (15 % of a glyph's pixels on a dark picture), bright patches of a picture with
                // dark flecks. Counting the taps in place of "any" made the holes whole and the flecks
                // into blotches (tried and rejected).
                // The feature's own brightness over about 10 px, so a fleck of a few px (a fragment along
                // an edge, a dot) is not singled out: darkened on its own it would read as dirt.
                lf = lc * 0.2;
                lf += lum(bd(input, at + float2(5.0, 0.0))) * 0.2;
                lf += lum(bd(input, at - float2(5.0, 0.0))) * 0.2;
                lf += lum(bd(input, at + float2(0.0, 5.0))) * 0.2;
                lf += lum(bd(input, at - float2(0.0, 5.0))) * 0.2;
                if (isolate < 1.5)
                {
                    isolated = smoothstep(0.05, 0.15, lf - nearMax) * smoothstep(0.05, 0.15, lf - farMax) * edgeAware;
                    ringTop = max(nearMax, farMax);
                }
                else
                {
                    // 2: the same question put to the blurred picture alone, so that neighbouring pixels
                    // of one feature get one answer. Brighter than the blur r0 away in every direction;
                    // those eight directions alike (`uneven`: a line of text runs on to both sides, a
                    // busy picture differs all round); and smaller than the blur (`filled`: inside a
                    // large bright region the blur under the pixel is as bright as the pixel).
                    float uneven = (sMax - sMin) / max(s0 - sMin, 0.01);
                    float filled = (s0 - sMin) / max(lf - sMin, 1e-3);
                    isolated = smoothstep(0.05, 0.15, lf - sMax) * (1.0 - smoothstep(0.4, 0.8, uneven))
                        * (1.0 - smoothstep(0.35, 0.6, filled)) * edgeAware;
                    ringTop = sMax;
                }
            }
        }
        if (spread > 0.0 || levelMax > 0.0)
        {
            float mean = 0.0;
            float top = 0.0;
            float count = 9.0;
            if (quality < 0.5)
            {
                [loop] for (int q = 0; q < 9; q++)
                {
                    float2 f = float2((q % 3) * 0.35 + 0.15, (q / 3) * 0.35 + 0.15);
                    float v = lum(soft(input, f * input.size));
                    mean += v;
                    top = max(top, v);
                }
            }
            else
            {
                // A 2x2 grid over the bar in place of 3x3.
                count = 4.0;
                [loop] for (int q = 0; q < 4; q++)
                {
                    float2 f = float2((q % 2) * 0.5 + 0.25, (q / 2) * 0.5 + 0.25);
                    float v = lum(soft(input, f * input.size));
                    mean += v;
                    top = max(top, v);
                }
            }
            around = lerp(around, mean / count, spread);
            // The bar's level: the darkening eased toward one level from the brightest region, so a
            // large bright area does not darken as a blotch with its own edges. An isolated bright
            // feature may keep its own darkening where that is more (`isolate`).
            float level = lerp(around, top, levelMax);
            peak = max(around, level);
            around = level;
        }
        float bright = curve(around);

        // Inside: liquid-clear.
        float4 c = c0;
        if (r > 0.0)
        {
            float4 ring = c * 0.2;
            if (quality < 0.5)
            {
                [loop] for (int i = 0; i < 8; i++)
                {
                    float t = i * 0.785398 + 0.3927;
                    float2 d = float2(cos(t), sin(t));
                    ring += bd(input, at + d * r) * 0.05;
                    ring += bd(input, at + d * (0.5 * r)) * 0.05;
                }
            }
            else if (quality < 1.5)
            {
                // Four directions at both radii, each tap weighing twice as much.
                [loop] for (int i = 0; i < 4; i++)
                {
                    float t = i * 1.570796 + 0.3927;
                    float2 d = float2(cos(t), sin(t));
                    ring += bd(input, at + d * r) * 0.1;
                    ring += bd(input, at + d * (0.5 * r)) * 0.1;
                }
            }
            else
            {
                // Four directions at the mean of the two radii.
                [loop] for (int i = 0; i < 4; i++)
                {
                    float t = i * 1.570796 + 0.3927;
                    ring += bd(input, at + float2(cos(t), sin(t)) * (0.75 * r)) * 0.2;
                }
            }
            c = ring;
        }
        float a = max(c.a, 1e-4);
        // Clamped: 8-bit premultiplied colour over a small alpha can exceed 1 once divided.
        float3 rgb = saturate(c.rgb / a);
        if (dispersion > 0.0)
        {
            float4 cr = bd(input, stayOut(input.px, input.px + shift * (1.0 + dispersion), 1.0));
            float4 cb = bd(input, stayOut(input.px, input.px + shift * (1.0 - dispersion), 1.0));
            // The split, not the sample: red and blue keep the ring's blur and move by what the offset
            // tap differs from the centre tap. Replacing them with single unblurred taps left green
            // alone blurred, so every fine bright detail (a subtitle's strokes) turned magenta with a
            // green halo, also where the glass does not bend at all. Limited, so a white edge on a
            // dark picture gets a tint of a fringe and not a full-strength one.
            float a0 = max(c0.a, 1e-4);
            rgb.r += clamp(cr.r / max(cr.a, 1e-4) - c0.r / a0, -0.12, 0.12);
            rgb.b += clamp(cb.b / max(cb.a, 1e-4) - c0.b / a0, -0.12, 0.12);
        }

        float l = luminance709(rgb);
        // The boost fades in with the colour's own colourfulness: none for a near-neutral (a warm white
        // stays the white it was).
        float colourful = max(rgb.r, max(rgb.g, rgb.b)) - min(rgb.r, min(rgb.g, rgb.b));
        rgb = l + (rgb - l) * lerp(1.0, saturation, smoothstep(0.04, 0.20, colourful));

        float darken = localDark * bright;
        if (isolated > 0.0 && peak > around)
        {
            // An isolated feature: its own darkening, but never so much that it ends darker than the
            // brightest of its surroundings does (lightness falls by 0.85 x the darkening), so it is
            // dimmed toward them and not turned into a dark fleck.
            float own = localDark * curve(peak);
            float cap = (1.0 - ringTop * (1.0 - 0.85 * darken) / max(lf, 1e-3)) / 0.85;
            darken = lerp(darken, max(darken, min(own, cap)), isolated);
        }

        if (mode < 0.5)
        {
            rgb *= 1.0 - darken;
            float sm = smoke * darken;
            float mm = around * (1.0 - darken);
            float l2 = luminance709(rgb);
            float3 vivid = l2 + (rgb - l2) * (1.0 + 0.8 * sm);
            vivid = mm + (vivid - mm) * (1.0 + 0.6 * sm);
            rgb = lerp(rgb, saturate(vivid) * float3(0.97, 0.985, 1.02), saturate(smoke));
        }
        else
        {
            float3 lab = toOklab(saturate(rgb));
            // Lightness down by the darkening (as the multiply's luminance would), chroma kept
            // (mode 1) or eased toward a neutral cool smoke (mode 2).
            float keepL = 1.0 - darken * 0.85;
            lab.x *= keepL;
            if (mode > 2.5)
            {
                // Gold: yellows turn toward a warm gold as they darken (a darkened yellow reads as
                // olive), chroma kept.
                // atan2(0, 0) is undefined (NaN on Apple GPUs, measured); an exact neutral has no hue to turn.
                float ch = length(lab.yz);
                float hue = ch > 1e-6 ? atan2(lab.z, lab.y) : 0.0;
                // Half as wide on the green side: a yellow-green is a green, not a yellow to turn gold.
                // Squared by hand: pow() of a negative base (every hue below 110 deg) is undefined.
                float gw = (hue - 1.92) / (hue > 1.92 ? 0.22 : 0.45);
                float w = exp(-gw * gw);
                // Near the neutral axis chroma falls with lightness (what a multiply in linear light does, so
                // an off-white keeps its saturation and does not turn salmon) and the hue is left alone; a
                // vivid colour keeps its chroma and its gold turn as before.
                float vivid = smoothstep(0.02, 0.10, ch);
                hue -= 0.5 * darken * w * vivid;
                lab.yz = float2(cos(hue), sin(hue)) * ch * lerp(keepL, 1.0 + 0.1 * darken, vivid);
            }
            else if (mode > 1.5)
            {
                lab.yz *= 1.0 - 0.45 * darken;
                lab.yz += float2(-0.004, -0.012) * darken * smoke;
            }
            else
            {
                lab.yz *= 1.0 - 0.1 * darken * smoke;
            }
            rgb = fromOklab(lab);
        }
        rgb *= 1.0 - rimDark * edge * edge;

        float facing = dot(normal, float2(-0.6, -0.8));
        float line = saturate(1.0 - (-input.sd) / (1.5 * input.scale));
        float light = line * (0.30 + 0.70 * saturate(facing) + 0.40 * saturate(-facing));
        float glow = pow(edge, 4.0) * saturate(facing) * 0.18;
        rgb += specular * (light + glow);
        rgb = saturate(rgb);

        return float4(rgb * a, a);
    }
};
