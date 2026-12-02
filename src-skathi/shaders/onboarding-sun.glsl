// The onboarding backdrop: a sun in the look of a 304 Å solar image, drawn by mpv as a user shader
// over a synthetic source, so it goes down the path of a real video and the glass bar refracts it.
// The same picture as the landing page's (site/src/scripts/v2/sun.ts), in mpv's hook format.
//
// The picture is laid out in the WINDOW's space, not the source's: the demo plays with
// `keepaspect=no`, so mpv stretches the source over the whole window, and the shader undoes the
// stretch by working in `target_size` pixels. The disc is round and the glow reaches every edge in
// a window of any shape; there is no letterbox to end the glow on a line.
//
// This file is the `source` level (demo-sun.ts): everything per source pixel. The default level is
// onboarding-sun-detail.glsl, which repeats this file's parameters, noise and colours; a change here
// is a change there (sun-shaders.test.ts fails otherwise).
//
// Cost is the source's size: the hook runs once per source pixel per source frame (MAIN), and mpv
// scales the result to the window as it scales any video. Time is the renderer's frame counter
// over the source's frame rate (`sun_fps`), which never wraps and has no seam.

//!PARAM sun_x
//!DESC centre, right of the window's middle, in the unit sun_r is in
//!TYPE float
//!MINIMUM -3.0
//!MAXIMUM 3.0
0.0

//!PARAM sun_y
//!DESC centre, above the window's middle, in the unit sun_r is in
//!TYPE float
//!MINIMUM -3.0
//!MAXIMUM 3.0
0.02

//!PARAM sun_r
//!DESC radius, in heights of the window, or of a 4:3 box across it where the window is narrower
//!TYPE float
//!MINIMUM 0.05
//!MAXIMUM 3.0
0.37

//!PARAM sun_glow
//!DESC strength of the wide halo around the disc; 0 leaves the thin corona alone
//!TYPE float
//!MINIMUM 0.0
//!MAXIMUM 4.0
1.0

//!PARAM sun_detail
//!DESC surface frequency: a bigger disc wants finer texture
//!TYPE float
//!MINIMUM 0.25
//!MAXIMUM 4.0
1.0

//!PARAM sun_spin
//!DESC turn speed, radians a second
//!TYPE float
//!MINIMUM 0.0
//!MAXIMUM 1.0
0.014

//!PARAM sun_fps
//!DESC the source's frame rate: what one count of `frame` is worth
//!TYPE float
//!MINIMUM 1.0
//!MAXIMUM 240.0
30.0

//!PARAM sun_kindle
//!DESC seconds the light takes to spread from the centre to the limb; 0 starts lit
//!TYPE float
//!MINIMUM 0.0
//!MAXIMUM 20.0
2.5

//!PARAM sun_freeze
//!DESC a fixed time in seconds instead of the clock, for comparing captures; negative: the clock
//!TYPE float
//!MINIMUM -1.0
//!MAXIMUM 100000.0
-1.0

//!PARAM sun_quality
//!DESC 2: every layer; 1: no granulation; 0: no granulation, three octaves everywhere
//!TYPE DEFINE
//!MINIMUM 0
//!MAXIMUM 2
2

//!HOOK MAIN
//!BIND HOOKED
//!DESC onboarding sun

vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float fbm3(vec3 p) {
  float f = 0.5 * snoise(p);
  f += 0.25 * snoise(p * 2.03);
  f += 0.125 * snoise(p * 4.01);
  return f / 0.875;
}

float fbm4(vec3 p) {
#if sun_quality == 0
  return fbm3(p);
#else
  float f = 0.5 * snoise(p);
  f += 0.25 * snoise(p * 2.02);
  f += 0.125 * snoise(p * 4.03);
  f += 0.0625 * snoise(p * 8.05);
  return f / 0.9375;
#endif
}

// Ember, red-orange, amber, pale gold, then near white where the active regions burn hottest.
vec3 ramp(float h) {
  h = clamp(h, 0.0, 1.2);
  vec3 c = mix(vec3(0.05, 0.012, 0.004), vec3(0.56, 0.165, 0.063), smoothstep(0.0, 0.3, h));
  c = mix(c, vec3(0.91, 0.34, 0.165), smoothstep(0.24, 0.46, h));
  c = mix(c, vec3(0.96, 0.6, 0.24), smoothstep(0.52, 0.7, h));
  c = mix(c, vec3(1.0, 0.85, 0.6), smoothstep(0.7, 0.86, h));
  c = mix(c, vec3(1.0, 0.98, 0.92), smoothstep(0.86, 1.05, h));
  return c;
}

vec4 hook() {
  // The window, in its own pixels: where the picture ends up, whatever the source's shape.
  vec2 res = target_size;
  // mpv's rows run down; the picture is described with y up.
  vec2 frag = vec2(HOOKED_pos.x, 1.0 - HOOKED_pos.y) * res;
  // One source pixel in window pixels, for the limb's edge: it is drawn at the source's
  // resolution and scaled after.
  float texel = max(1.0, max(res.x / HOOKED_size.x, res.y / HOOKED_size.y));
  // The disc keeps its share of the height until the window is narrower than 4:3: one unit for
  // everything, the radius and the centre's place alike, and the place counted from the window's
  // middle. So two windows show the same picture at two scales about their middles, however their
  // shapes differ, and a held frame scaled about its middle through a fullscreen transition
  // (child.rs `freeze`, live_resize.rs `similar_hold`) is the frame the next size draws. With
  // the centre a fraction of the width, as it was, the sun moved sideways when the first frame of
  // the new size arrived.
  float unit = min(res.y, res.x * 0.75);
  float rpx = sun_r * unit;
  vec2 p = (frag - (0.5 * res + vec2(sun_x, sun_y) * unit)) / rpx;
  float r = length(p);
  float t = sun_freeze >= 0.0 ? sun_freeze : float(frame) / sun_fps;
  // Kindling: 0 a dark disc, 1 lit. Starts lit when `sun_kindle` is 0.
  float ig = sun_kindle > 0.0 ? clamp(t / sun_kindle, 0.0, 1.0) : 1.0;
  ig = ig * ig * (3.0 - 2.0 * ig);
  vec3 col = vec3(0.0);

  if (r < 1.0) {
    float z = sqrt(1.0 - r * r);
    vec3 n = vec3(p.x, p.y, z);
    float a = t * sun_spin;
    float ca = cos(a), sa = sin(a);
    n = vec3(ca * n.x + sa * n.z, n.y, -sa * n.x + ca * n.z);

    vec3 q = n * 2.2 * sun_detail;
    vec2 w = vec2(fbm3(q + vec3(0.0, 0.0, t * 0.03)), fbm3(q + vec3(5.2, 1.3, -t * 0.025)));
    float g = fbm4(n * 5.0 * sun_detail + vec3(w * 1.6, t * 0.02));
    float fil = abs(snoise(n * 22.0 * sun_detail + vec3(w * 3.0, t * 0.05)));
    float act = fbm3(n * 1.4 + vec3(11.7, 3.1, t * 0.008));
    float lat = abs(n.y);
    float belt = smoothstep(0.06, 0.26, lat) * (1.0 - smoothstep(0.5, 0.74, lat));
    act = smoothstep(0.1, 0.55, act) * belt;

    float h = 0.45 + 0.3 * g;
    // Filaments and granulation fade towards the limb, where the real ones are foreshortened away.
    h -= (1.0 - smoothstep(0.0, 0.1, fil)) * 0.12 * smoothstep(0.05, 0.4, z);
#if sun_quality == 2
    float gran = snoise(n * 46.0 * sun_detail + vec3(0.0, 0.0, t * 0.08));
    h += max(gran, 0.0) * 0.1 * smoothstep(0.15, 0.6, z);
#endif
    h += act * (0.4 + 0.35 * g);
    // Limb darkening: the edge dimmer and redder than the middle, as the real one is (we see cooler,
    // higher layers there), so the disc reads as a ball. It was the other way round, a brighter rim,
    // which made it a flat coin. Faculae, bright near the limb in the active belts, sit on top.
    h *= 0.6 + 0.4 * sqrt(z);
    h += act * (1.0 - smoothstep(0.08, 0.45, z)) * 0.16;
    h *= mix(0.3, 1.0, ig);

    float front = ig * 2.25;
    float reveal = 1.0 - smoothstep(front - 0.35, front, r);
    col = ramp(h) * smoothstep(0.0, 0.25, ig) * mix(0.1, 1.0, reveal);
    // The limb's edge, its two ends in increasing order: smoothstep with them the other way round is
    // left undefined by GLSL, whatever most implementations do with it.
    col *= 1.0 - smoothstep(1.0 - 1.5 * texel / rpx, 1.0 + 0.5 * texel / rpx, r);
  }

  // The corona and prominences wait for the light to reach the limb.
  float rim = smoothstep(0.35, 0.65, ig) * ig;
  float d = r - 1.0;
  if (d > -0.02 && d < 0.3) {
    float ang = atan(p.y, p.x);
    vec3 ap = vec3(cos(ang) * 4.0, sin(ang) * 4.0, t * 0.05);
    float sp = fbm3(ap);
    float spic = smoothstep(0.05, 0.7, sp);
    float dd = max(d, 0.0);
    float prom = spic * exp(-dd * (60.0 - spic * 42.0));
    col += vec3(0.96, 0.45, 0.18) * prom * 0.75 * rim * smoothstep(-0.006, 0.004, d);
  }
  float glow = exp(-max(d, 0.0) * 6.0) * smoothstep(-0.012, 0.0, d);
  col += vec3(0.91, 0.3, 0.12) * glow * 0.45 * rim;

  // The halo: a warm light that falls off over several radii, so the dark around the disc is
  // never quite black and a bar that the disc is not behind still has a gradient to bend. Two
  // terms: a near one that carries the corona's orange outwards, and a far one, deeper red, with
  // a long tail (1/(1+x²) has no edge to see, where an exponential's last steps band).
  float dd0 = max(d, 0.0);
  float edge = smoothstep(-0.012, 0.0, d);
  float near = exp(-dd0 * 1.7);
  float far = 1.0 / (1.0 + dd0 * dd0 * 1.4);
  vec3 halo = vec3(0.95, 0.36, 0.11) * near * 0.20 + vec3(0.62, 0.13, 0.035) * far * 0.115;
  col += halo * sun_glow * rim * edge;

  // A grain of one 8-bit step (two draws, triangular), so the long falloff does not band.
  vec2 gp = HOOKED_pos * HOOKED_size;
  // A hash of multiplies and fract() only. The usual fract(sin(x) * 43758.5) asks sin() of
  // arguments in the tens of thousands, where GPUs differ in how many of its bits are right, so the
  // grain could come out as stripes or blocks on one GPU and not on another.
  vec3 g1 = fract(vec3(gp.xyx) * 0.1031);
  g1 += dot(g1, g1.yzx + 33.33);
  float n1 = fract((g1.x + g1.y) * g1.z);
  vec3 g2 = fract(vec3(gp.yxy) * vec3(0.1030, 0.0973, 0.1099));
  g2 += dot(g2, g2.yzx + 19.19);
  float n2 = fract((g2.x + g2.y) * g2.z);
  col += (n1 + n2 - 1.0) / 255.0;
  return vec4(max(col, vec3(0.0)), 1.0);
}
