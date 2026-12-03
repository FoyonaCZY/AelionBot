// WebGL2 programs behind Video Studio's effects and transitions (shared/video/video-effects-catalog.ts lists them).
// Browser-safe: the hidden video engine and the preview player iframe both register these.
//
// What the renderer hands a program: canvas-sized RGBA8 textures (an item's picture is already placed on the canvas),
// premultiplied alpha, sRGB values, v_uv with y up. Effects un-premultiply, work on straight colour and premultiply
// again; transitions mix premultiplied colour. Lengths given in px are pixels of a frame whose short side is 1080,
// scaled to the texture being drawn, so preview quality, project size and export size don't change the look.
import type {
  MaterialUniformBinding,
  WebGl2MaterialPassInput,
  WebGl2MaterialProgram,
} from '@aelionsdk/material-compiler';
import type { VideoEffectPreset, VideoTransitionPreset } from '../../../shared/types/video-studio-types';
import { videoEffectSpec } from '../../../shared/video/video-effects-catalog';

const NODE_SET = 'aelion.studio/1.0.0';

const COMMON = `const float PI = 3.14159265358979;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float luma(vec3 c) { return dot(c, LUMA); }
vec3 straight(vec4 c) { return c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0); }
vec4 premultiplied(vec3 rgb, float a) { return vec4(clamp(rgb, 0.0, 1.0) * a, a); }
vec3 toLinear(vec3 c) {
  c = max(c, 0.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 toSrgb(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec2 chromaOf(vec3 c) { float y = luma(c); return vec2((c.b - y) / 1.8556, (c.r - y) / 1.5748); }
vec3 fromLumaChroma(float y, vec2 ch) {
  float r = y + 1.5748 * ch.y;
  float b = y + 1.8556 * ch.x;
  return vec3(r, (y - 0.2126 * r - 0.0722 * b) / 0.7152, b);
}
uint hashU(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
float hash(vec2 cell, float seed, uint salt) {
  uvec2 q = uvec2(ivec2(floor(cell)) + 65536);
  return float(hashU(q.x ^ hashU(q.y ^ hashU(uint(max(seed, 0.0)) ^ hashU(salt))))) / 4294967295.0;
}
vec2 mirrored(vec2 uv) { vec2 m = mod(uv, 2.0); return mix(m, 2.0 - m, step(1.0, m)); }
float easeInOut(float t) { return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(2.0 - 2.0 * t, 3.0) * 0.5; }
float easeSine(float t) { return 0.5 - 0.5 * cos(PI * t); }
// Interleaved gradient noise: a per-pixel offset that turns sampling bands into fine noise.
float jitter() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }
float easeInOutSlope(float t) { return t < 0.5 ? 12.0 * t * t : 12.0 * (1.0 - t) * (1.0 - t); }
const int MAX_TAPS = 24;
// Whole texels between gaussian()'s fetches: 1 while 3 sigma fits in MAX_TAPS pairs, more beyond that (up to 16).
float gaussianGap(float sigma) { return sigma <= 8.0 ? 1.0 : clamp(ceil(3.0 * sigma / float(MAX_TAPS)), 1.0, 16.0); }
// One axis of a Gaussian out to 3 sigma. Up to 8 px sigma every texel is read (in pairs, through linear filtering);
// beyond that MAX_TAPS fetches a side every gap texels, and gapFill() with the same gap afterwards cancels the
// aliasing that spacing would cause.
vec4 gaussian(sampler2D tex, vec2 uv, vec2 texel, float sigma) {
  vec4 sum = texture(tex, uv);
  if (sigma < 0.3) return sum;
  float k = -0.5 / (sigma * sigma);
  float total = 1.0;
  float gap = gaussianGap(sigma);
  if (gap <= 1.0) {
    int pairs = int(ceil(1.5 * sigma));
    for (int i = 0; i < MAX_TAPS; i++) {
      if (i >= pairs) break;
      float a = float(2 * i + 1);
      float wa = exp(a * a * k);
      float wb = exp((a + 1.0) * (a + 1.0) * k);
      float o = a + wb / (wa + wb);
      sum += (texture(tex, uv + texel * o) + texture(tex, uv - texel * o)) * (wa + wb);
      total += 2.0 * (wa + wb);
    }
  } else {
    for (int i = 1; i <= MAX_TAPS; i++) {
      float o = float(i) * gap;
      float w = exp(o * o * k);
      sum += (texture(tex, uv + texel * o) + texture(tex, uv - texel * o)) * w;
      total += 2.0 * w;
    }
  }
  return sum / total;
}
// A box exactly gap texels wide (half weight on the end texels when even): zero response at every multiple of
// 1 / gap, which is where gaussian()'s spaced fetches alias.
vec4 gapFill(sampler2D tex, vec2 uv, vec2 texel, float gap) {
  if (gap <= 1.0) return texture(tex, uv);
  float halfWidth = gap * 0.5;
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -8; i <= 8; i++) {
    float t = float(i);
    if (abs(t) > halfWidth) continue;
    float w = abs(t) == halfWidth ? 0.5 : 1.0;
    sum += texture(tex, uv + texel * t) * w;
    total += w;
  }
  return sum / total;
}`;

function header(samplers: readonly string[], uniforms: readonly string[]): string {
  return `#version 300 es
precision highp float;
precision highp int;
${samplers.map((name) => `uniform sampler2D u_input_${name};`).join('\n')}
${uniforms.map((name) => `uniform float ${name};`).join('\n')}
in vec2 v_uv;
out vec4 out_color;
${COMMON}`;
}

function parameterUniform(id: string): MaterialUniformBinding {
  return { name: `u_parameter_${id}`, type: 'float', source: { kind: 'parameter', id } };
}

const PROGRESS_UNIFORM: MaterialUniformBinding = {
  name: 'u_system_transitionProgress',
  type: 'float',
  source: { kind: 'system', id: 'transitionProgress' },
};

interface PassSpec {
  readonly id: string;
  readonly kind?: 'draw' | 'blur-horizontal' | 'blur-vertical';
  readonly inputs: readonly WebGl2MaterialPassInput[];
  readonly fragmentShader: string;
  readonly samples: number;
}

function program(
  id: string,
  inputPorts: readonly string[],
  uniforms: readonly MaterialUniformBinding[],
  passes: readonly PassSpec[],
): WebGl2MaterialProgram {
  const last = passes.at(-1);
  if (!last) throw new Error(`Program ${id} has no pass`);
  return {
    backend: 'webgl2',
    nodeSet: NODE_SET,
    graphHash: `aelion-studio-${id}-v1`,
    inputPorts,
    uniforms,
    fragmentShader: last.fragmentShader,
    executionPlan: {
      passes: passes.map((pass) => ({
        id: pass.id,
        kind: pass.kind ?? 'draw',
        nodes: [pass.id],
        estimatedTextureSamples: pass.samples,
      })),
      intermediateTextureCount: passes.length - 1,
    },
    ...(passes.length > 1
      ? {
          passes: passes.map((pass) => ({
            id: pass.id,
            inputs: pass.inputs,
            uniforms,
            fragmentShader: pass.fragmentShader,
          })),
        }
      : {}),
  };
}

const external = (sampler: string, port = sampler): WebGl2MaterialPassInput => ({
  sampler,
  source: { kind: 'external', port },
});
const fromPass = (passId: string): WebGl2MaterialPassInput => ({ sampler: 'source', source: { kind: 'pass', passId } });

// ---------------------------------------------------------------------------------------------------------------
// Effects

const EFFECT_HELPERS = `vec2 sourceSize() { return vec2(textureSize(u_input_source, 0)); }
// Texels per px of a 1080-line frame.
float refPx() { vec2 s = sourceSize(); return min(s.x, s.y) / 1080.0; }`;

function effectShader(params: readonly string[], body: string, helpers = ''): string {
  return `${header(
    ['source'],
    params.map((id) => `u_parameter_${id}`),
  )}
${EFFECT_HELPERS}
${helpers}
void main() {
${body}
}`;
}

/** A look: \`look(c)\` maps straight sRGB colour to the full look; intensity mixes it in. */
function lookBody(): string {
  return `  vec4 src = texture(u_input_source, v_uv);
  vec3 c = straight(src);
  out_color = premultiplied(mix(c, look(c), clamp(u_parameter_intensity, 0.0, 1.0)), src.a);`;
}

/** Straight-colour effect: \`c\` and \`src\` are in scope, the body updates \`c\`. */
function colorBody(body: string): string {
  return `  vec4 src = texture(u_input_source, v_uv);
  vec3 c = straight(src);
${body}
  out_color = premultiplied(c, src.a);`;
}

const LOOKS: Readonly<Partial<Record<VideoEffectPreset, string>>> = {
  // Hues settle towards orange (skin) or teal, whichever basin they are in, and lose colour the further out they
  // sit; the basins meet between magenta and red and between yellow and green, where nothing moves, so gradients
  // stay continuous. Shadows go teal, highlights warm, with a gentle S curve.
  'teal-orange': `const float ORANGE = 132.0;
const float TEAL = 312.0;
const float SPLIT_LOW = 40.0;
const float SPLIT_HIGH = 175.0;
vec2 settle(float hue, float target, float low, float high) {
  float d = hue - target;
  float s = abs(d) / (d < 0.0 ? target - low : high - target);
  return vec2(target + d * (0.3 + 0.7 * s), mix(1.15, 0.75, s));
}
vec3 look(vec3 c) {
  float y = luma(c);
  vec2 ch = chromaOf(c);
  float mag = length(ch);
  if (mag > 1e-5) {
    float hue = mod(degrees(atan(ch.y, ch.x)) - SPLIT_LOW, 360.0) + SPLIT_LOW;
    vec2 moved = hue < SPLIT_HIGH
      ? settle(hue, ORANGE, SPLIT_LOW, SPLIT_HIGH)
      : settle(hue, TEAL, SPLIT_HIGH, SPLIT_LOW + 360.0);
    ch = vec2(cos(radians(moved.x)), sin(radians(moved.x))) * mag * moved.y;
  }
  vec2 orange = vec2(cos(radians(ORANGE)), sin(radians(ORANGE)));
  ch += orange * (0.045 * smoothstep(0.4, 1.0, y) - 0.06 * (1.0 - smoothstep(0.0, 0.55, y)));
  y = mix(y, y * y * (3.0 - 2.0 * y), 0.35);
  return fromLumaChroma(y, ch);
}`,
  // The film process skipping the bleach: the black-and-white image overlaid on the colour one.
  'bleach-bypass': `vec3 look(vec3 c) {
  float y = luma(c);
  vec3 lo = 2.0 * c * y;
  vec3 hi = 1.0 - 2.0 * (1.0 - y) * (1.0 - c);
  vec3 v = mix(lo, hi, clamp(10.0 * (y - 0.45), 0.0, 1.0));
  return mix(vec3(luma(v)), v, 0.75);
}`,
  // Muted colour, warm-brown blacks and creamy whites, cyan-green shadows, yellow highlights.
  vintage: `vec3 look(vec3 c) {
  float y = luma(c);
  vec3 v = mix(vec3(y), c, 0.7);
  v = mix(v, v * v * (3.0 - 2.0 * v), 0.25);
  v += (1.0 - smoothstep(0.0, 0.5, y)) * vec3(-0.01, 0.025, 0.035) + smoothstep(0.45, 1.0, y) * vec3(0.05, 0.03, -0.06);
  return mix(vec3(0.09, 0.075, 0.06), vec3(0.97, 0.93, 0.82), clamp(v, 0.0, 1.0));
}`,
  // A cooler white balance (in linear light), slightly muted, blue in the shadows.
  cool: `vec3 look(vec3 c) {
  vec3 gains = vec3(0.84, 0.97, 1.22);
  gains /= dot(gains, LUMA);
  vec3 v = toSrgb(toLinear(c) * gains);
  float y = luma(v);
  v = mix(vec3(y), v, 0.88);
  return v + (1.0 - smoothstep(0.0, 0.5, y)) * vec3(-0.005, 0.005, 0.025);
}`,
  // Contrasty black and white through a yellow filter.
  noir: `vec3 look(vec3 c) {
  float y = dot(c, vec3(0.34, 0.56, 0.10));
  y = clamp((y - 0.5) * 1.25 + 0.48, 0.0, 1.0);
  y = mix(y, y * y * (3.0 - 2.0 * y), 0.6);
  return vec3(y);
}`,
  // Lifted blacks, softer whites, less contrast and colour.
  faded: `vec3 look(vec3 c) {
  vec3 v = mix(vec3(luma(c)), c, 0.72);
  v = mix(vec3(0.5), v, 0.88);
  return mix(vec3(0.13, 0.12, 0.12), vec3(0.95, 0.94, 0.92), v);
}`,
};

const COLOR_ADJUST = colorBody(`  float temperature = clamp(u_parameter_temperature, -100.0, 100.0) / 100.0;
  float tint = clamp(u_parameter_tint, -100.0, 100.0) / 100.0;
  // White balance and exposure in linear light; the gains keep grey's brightness.
  vec3 gains = exp2(vec3(0.5 * temperature + 0.15 * tint, -0.3 * tint, -0.5 * temperature + 0.15 * tint));
  gains /= dot(gains, LUMA);
  c = toSrgb(toLinear(c) * gains * exp2(clamp(u_parameter_exposure, -3.0, 3.0)));
  // Shadows and highlights move the tones around a quarter and three quarters of the range; black and white stay.
  float y = luma(c);
  float t = clamp(y, 0.0, 1.0);
  float shadows = clamp(u_parameter_shadows, -100.0, 100.0) / 100.0;
  float highlights = clamp(u_parameter_highlights, -100.0, 100.0) / 100.0;
  float low = t * pow(1.0 - t, 3.0) * 9.4815;
  float high = pow(t, 3.0) * (1.0 - t) * 9.4815;
  float target = y + (shadows > 0.0 ? 0.22 : 0.1) * shadows * low + (highlights > 0.0 ? 0.1 : 0.22) * highlights * high;
  c = y > 0.001 ? c * (target / y) : c + (target - y);
  c = clamp(c, 0.0, 1.0);
  // Contrast: an S curve around the middle that keeps black and white; below zero it flattens towards grey.
  float contrast = clamp(u_parameter_contrast, -100.0, 100.0) / 100.0;
  if (contrast > 0.0) {
    float k = 1.0 + 1.2 * contrast;
    vec3 lo = 0.5 * pow(2.0 * c, vec3(k));
    vec3 hi = 1.0 - 0.5 * pow(max(2.0 - 2.0 * c, 0.0), vec3(k));
    c = mix(lo, hi, step(0.5, c));
  } else {
    c = 0.5 + (c - 0.5) * (1.0 + 0.6 * contrast);
  }
  // Saturation scales every colour; vibrance mostly the muted ones.
  float saturation = 1.0 + clamp(u_parameter_saturation, -100.0, 100.0) / 100.0;
  float vibrance = clamp(u_parameter_vibrance, -100.0, 100.0) / 100.0;
  y = luma(c);
  float chroma = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
  c = y + (c - y) * saturation * (1.0 + vibrance * (1.0 - smoothstep(0.0, 0.75, chroma)));`);

const COLOR_BALANCE = colorBody(`  float y = clamp(luma(c), 0.0, 1.0);
  c += (1.0 - y) * (1.0 - y) * hueTint(u_parameter_shadowsHue) * clamp(u_parameter_shadowsAmount, 0.0, 100.0) * 0.003;
  c += 2.0 * y * (1.0 - y) * hueTint(u_parameter_midtonesHue) * clamp(u_parameter_midtonesAmount, 0.0, 100.0) * 0.005;
  c += y * y * hueTint(u_parameter_highlightsHue) * clamp(u_parameter_highlightsAmount, 0.0, 100.0) * 0.003;`);

const HUE_TINT = `// The chroma of a fully saturated hue, without its brightness.
vec3 hueTint(float degrees) {
  vec3 k = mod(vec3(5.0, 3.0, 1.0) + degrees / 60.0, 6.0);
  vec3 rgb = 1.0 - clamp(min(k, 4.0 - k), 0.0, 1.0);
  return rgb - luma(rgb);
}`;

// Sixteen samples across a span; a second pass across one sixteenth of it fills the gaps (256 samples in all).
const STREAK = `vec4 streak(vec2 uv, vec2 stepUv, float span) {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    sum += texture(u_input_source, uv + stepUv * (((float(i) + 0.5) / 16.0 - 0.5) * span));
  }
  return sum / 16.0;
}`;

function directionalBlurPass(divisor: number): string {
  return `  float span = max(u_parameter_amount, 0.0) * refPx() / ${divisor.toFixed(1)};
  float angle = radians(u_parameter_angle);
  vec2 stepUv = vec2(cos(angle), -sin(angle)) / sourceSize();
  out_color = span < 0.25 ? texture(u_input_source, v_uv) : streak(v_uv, stepUv, span);`;
}

const ZOOM = `vec4 zoom(vec2 uv, vec2 center, float k) {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    sum += texture(u_input_source, center + (uv - center) * (1.0 + k * ((float(i) + 0.5) / 16.0 - 0.5)));
  }
  return sum / 16.0;
}`;

function zoomBlurPass(divisor: number): string {
  return `  float k = clamp(u_parameter_amount, 0.0, 100.0) / 100.0 * 0.4 / ${divisor.toFixed(1)};
  vec2 center = vec2(clamp(u_parameter_centerX, 0.0, 1.0), 1.0 - clamp(u_parameter_centerY, 0.0, 1.0));
  out_color = k < 1e-4 ? texture(u_input_source, v_uv) : zoom(v_uv, center, k);`;
}

/**
 * A separable Gaussian as four passes: along x, filling x's gaps, along y, filling y's gaps.
 * `sigma` is GLSL for the standard deviation in texels along `axis`, with `size` (texture size) in scope.
 */
function gaussianPasses(sigma: (axis: 'x' | 'y') => string): PassSource[] {
  return (['x', 'y'] as const).flatMap((axis) => {
    const texel = axis === 'x' ? 'vec2(1.0 / size.x, 0.0)' : 'vec2(0.0, 1.0 / size.y)';
    const head = `  vec2 size = vec2(textureSize(u_input_source, 0));
  float sigma = ${sigma(axis)};`;
    return [
      {
        kind: axis === 'x' ? 'blur-horizontal' : 'blur-vertical',
        body: `${head}
  out_color = gaussian(u_input_source, v_uv, ${texel}, sigma);`,
        samples: 1 + 2 * 24,
      },
      {
        kind: axis === 'x' ? 'blur-horizontal' : 'blur-vertical',
        body: `${head}
  out_color = gapFill(u_input_source, v_uv, ${texel}, gaussianGap(sigma));`,
        samples: 17,
      },
    ] satisfies PassSource[];
  });
}

interface EffectProgramSource {
  readonly helpers?: string;
  readonly body?: string;
  /** Passes in order, each reading the previous one's output (the first reads the input). */
  readonly passes?: readonly PassSource[];
  readonly samples?: number;
}

interface PassSource {
  readonly kind?: PassSpec['kind'];
  readonly body: string;
  readonly samples: number;
}

/** New studio effects, by preset. Invert, contrast and blur override the migration programs of the same id below. */
const EFFECT_SOURCES: Readonly<Partial<Record<VideoEffectPreset, EffectProgramSource>>> = {
  ...Object.fromEntries(
    Object.entries(LOOKS).map(([preset, helpers]) => [preset, { helpers, body: lookBody() } as EffectProgramSource]),
  ),
  'color-adjust': { body: COLOR_ADJUST },
  'color-balance': { helpers: HUE_TINT, body: COLOR_BALANCE },
  'directional-blur': {
    helpers: STREAK,
    passes: [
      { body: directionalBlurPass(1), samples: 16 },
      { body: directionalBlurPass(16), samples: 16 },
    ],
  },
  'zoom-blur': {
    helpers: ZOOM,
    passes: [
      { body: zoomBlurPass(1), samples: 16 },
      { body: zoomBlurPass(16), samples: 16 },
    ],
  },
  // Unsharp mask on luma only, so edges don't pick up colour fringes.
  sharpen: {
    samples: 9,
    body: `  vec2 t = max(u_parameter_radius, 0.1) * refPx() / sourceSize();
  vec4 c0 = texture(u_input_source, v_uv);
  vec4 blur = c0 * 4.0;
  blur += (texture(u_input_source, v_uv + vec2(t.x, 0.0)) + texture(u_input_source, v_uv - vec2(t.x, 0.0))
    + texture(u_input_source, v_uv + vec2(0.0, t.y)) + texture(u_input_source, v_uv - vec2(0.0, t.y))) * 2.0;
  blur += texture(u_input_source, v_uv + t) + texture(u_input_source, v_uv - t)
    + texture(u_input_source, v_uv + vec2(t.x, -t.y)) + texture(u_input_source, v_uv + vec2(-t.x, t.y));
  float detail = luma(c0.rgb - blur.rgb / 16.0);
  out_color = vec4(clamp(c0.rgb + detail * max(u_parameter_amount, 0.0) / 100.0, 0.0, c0.a), c0.a);`,
  },
  // Elliptical, following the frame; above zero darkens the edges, below zero lightens them.
  vignette: {
    body: colorBody(`  float amount = clamp(u_parameter_amount, -100.0, 100.0) / 100.0;
  float inner = clamp(u_parameter_size, 0.0, 100.0) / 100.0;
  float width = mix(0.05, 1.0, clamp(u_parameter_softness, 0.0, 100.0) / 100.0);
  float m = smoothstep(inner, inner + width, length(v_uv - 0.5) * 1.41421356);
  c = amount >= 0.0 ? c * (1.0 - m * amount) : mix(c, vec3(1.0), -m * amount);`),
  },
  // Monochrome value noise, strongest in the midtones; the same seed gives the same grain.
  grain: {
    samples: 1,
    helpers: `float valueNoise(vec2 p, float seed, uint salt) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i, seed, salt);
  float b = hash(i + vec2(1.0, 0.0), seed, salt);
  float c = hash(i + vec2(0.0, 1.0), seed, salt);
  float d = hash(i + vec2(1.0, 1.0), seed, salt);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
}`,
    body: colorBody(`  vec2 p = v_uv * sourceSize() / (max(u_parameter_size, 0.5) * refPx());
  float seed = floor(u_parameter_seed + 0.5);
  float n = valueNoise(p, seed, 1u) * 0.8 + valueNoise(p * 2.03 + 17.0, seed, 2u) * 0.45;
  float y = luma(c);
  float midtones = 1.0 - 0.65 * pow(abs(2.0 * y - 1.0), 2.0);
  c += n * clamp(u_parameter_amount, 0.0, 100.0) / 100.0 * 0.32 * midtones;`),
  },
  // Square cells from the centre; each takes the mean of nine samples so moving pictures don't flicker.
  pixelate: {
    samples: 9,
    body: `  vec2 size = sourceSize();
  float block = max(1.0, max(u_parameter_size, 2.0) * refPx());
  vec2 origin = size * 0.5 + (floor((v_uv * size - size * 0.5) / block)) * block;
  vec4 sum = vec4(0.0);
  for (int j = 0; j < 3; j++) {
    for (int i = 0; i < 3; i++) {
      sum += texture(u_input_source, (origin + (vec2(float(i), float(j)) * 2.0 + 1.0) / 6.0 * block) / size);
    }
  }
  out_color = sum / 9.0;`,
  },
  // Red one way, blue the other, along the angle (clockwise, 0° is to the right).
  'rgb-split': {
    samples: 3,
    body: `  float angle = radians(u_parameter_angle);
  vec2 offset = vec2(cos(angle), -sin(angle)) * max(u_parameter_amount, 0.0) * refPx() / sourceSize();
  vec4 r = texture(u_input_source, v_uv - offset);
  vec4 g = texture(u_input_source, v_uv);
  vec4 b = texture(u_input_source, v_uv + offset);
  out_color = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));`,
  },
  posterize: {
    body: colorBody(`  float levels = max(2.0, floor(u_parameter_levels + 0.5));
  c = floor(c * levels * 0.9999) / (levels - 1.0);`),
  },
  flip: {
    body: `  vec2 uv = v_uv;
  if (u_parameter_horizontal >= 0.5) uv.x = 1.0 - uv.x;
  if (u_parameter_vertical >= 0.5) uv.y = 1.0 - uv.y;
  out_color = texture(u_input_source, uv);`,
  },
  // Distance to the key colour in the CbCr plane (as OBS keys), measured against the key's own distance from grey so
  // a picked, less saturated screen colour keeps the subject; spill removes the key's hue from what stays.
  'chroma-key': {
    body: `  vec4 src = texture(u_input_source, v_uv);
  vec3 c = straight(src);
  vec2 key = chromaOf(clamp(vec3(u_parameter_keyR, u_parameter_keyG, u_parameter_keyB) / 255.0, 0.0, 1.0));
  vec2 ch = chromaOf(c);
  float y = luma(c);
  float keyLength = length(key);
  float reach = 1.4 * max(keyLength, 0.05);
  float similarity = clamp(u_parameter_similarity, 0.0, 100.0) / 100.0 * reach;
  float smoothness = clamp(u_parameter_smoothness, 0.0, 100.0) / 100.0 * reach;
  float d = distance(ch, key) - similarity;
  float alpha = smoothness > 1e-4 ? pow(clamp(d / smoothness, 0.0, 1.0), 1.5) : step(0.0, d);
  if (keyLength > 1e-4) {
    vec2 direction = key / keyLength;
    ch -= direction * max(dot(ch, direction), 0.0) * clamp(u_parameter_spill, 0.0, 100.0) / 100.0;
  }
  out_color = premultiplied(fromLumaChroma(y, ch), src.a * alpha);`,
  },
  'luma-key': {
    body: `  vec4 src = texture(u_input_source, v_uv);
  vec3 c = straight(src);
  float threshold = clamp(u_parameter_threshold, 0.0, 100.0) / 100.0;
  float softness = clamp(u_parameter_softness, 0.0, 100.0) / 100.0;
  float y = luma(c);
  float alpha = softness > 1e-4 ? smoothstep(threshold - softness * 0.5, threshold + softness * 0.5, y) : step(threshold, y);
  if (u_parameter_invert >= 0.5) alpha = 1.0 - alpha;
  out_color = premultiplied(c, src.a * alpha);`,
  },
};

function catalogParams(preset: VideoEffectPreset): string[] {
  return (videoEffectSpec(preset)?.params ?? []).map((param) => param.id);
}

function effectProgram(materialId: string, params: readonly string[], source: EffectProgramSource) {
  const uniforms = params.map(parameterUniform);
  if (source.passes) {
    return program(
      materialId,
      ['source'],
      uniforms,
      source.passes.map((pass, index) => ({
        id: `${materialId}:${String(index + 1)}`,
        kind: pass.kind,
        inputs: [index === 0 ? external('source') : fromPass(`${materialId}:${String(index)}`)],
        fragmentShader: effectShader(params, pass.body, source.helpers),
        samples: pass.samples,
      })),
    );
  }
  return program(materialId, ['source'], uniforms, [
    {
      id: materialId,
      inputs: [external('source')],
      fragmentShader: effectShader(params, source.body ?? '', source.helpers),
      samples: source.samples ?? 1,
    },
  ]);
}

/** Material id of a new studio effect. */
export function studioEffectMaterialId(preset: VideoEffectPreset): string {
  return `studio-${preset}`;
}

/** Programs for the effects introduced with the catalog, by preset. */
export function studioEffectPrograms(): Readonly<Partial<Record<VideoEffectPreset, WebGl2MaterialProgram>>> {
  return Object.fromEntries(
    Object.entries(EFFECT_SOURCES).map(([preset, source]) => {
      const id = preset as VideoEffectPreset;
      return [id, effectProgram(studioEffectMaterialId(id), catalogParams(id), source)];
    }),
  );
}

/**
 * Replacements for migration programs of the same id and parameters: a real separable Gaussian for blur (value is
 * the standard deviation in px of a width × height canvas, so it looks the same at any render size), hue rotation
 * with its matrix the right way round, and invert/contrast that keep transparent pixels clear.
 */
export function migrationOverridePrograms(): Readonly<Record<string, WebGl2MaterialProgram>> {
  return {
    'diffusion-blur': effectProgram('diffusion-blur', ['value', 'width', 'height'], {
      passes: gaussianPasses((axis) =>
        axis === 'x'
          ? 'max(u_parameter_value, 0.0) / max(u_parameter_width, 1.0) * size.x'
          : 'max(u_parameter_value, 0.0) / max(u_parameter_height, 1.0) * size.y',
      ),
    }),
    // The CSS hue-rotate matrix: luminance-preserving, white stays white.
    'diffusion-hue-rotate': effectProgram('diffusion-hue-rotate', ['value'], {
      body: colorBody(`  float angle = radians(u_parameter_value);
  float k = cos(angle);
  float s = sin(angle);
  c = vec3(
    dot(c, vec3(0.213 + k * 0.787 - s * 0.213, 0.715 - k * 0.715 - s * 0.715, 0.072 - k * 0.072 + s * 0.928)),
    dot(c, vec3(0.213 - k * 0.213 + s * 0.143, 0.715 + k * 0.285 + s * 0.140, 0.072 - k * 0.072 - s * 0.283)),
    dot(c, vec3(0.213 - k * 0.213 - s * 0.787, 0.715 - k * 0.715 + s * 0.715, 0.072 + k * 0.928 + s * 0.072))
  );`),
    }),
    'diffusion-invert': effectProgram('diffusion-invert', ['value'], {
      body: colorBody('  c = mix(c, 1.0 - c, clamp(u_parameter_value / 100.0, 0.0, 1.0));'),
    }),
    'diffusion-contrast': effectProgram('diffusion-contrast', ['value'], {
      body: colorBody('  c = (c - 0.5) * max(u_parameter_value, 0.0) / 100.0 + 0.5;'),
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Transitions: \`progress\` runs 0 → 1; at 0 the output is the outgoing clip, at 1 the incoming one.

const TRANSITION_HELPERS = `bool inside(vec2 uv) { return all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))); }
vec4 fromAt(vec2 uv) { return inside(uv) ? texture(u_input_from, uv) : vec4(0.0); }
vec4 toAt(vec2 uv) { return inside(uv) ? texture(u_input_to, uv) : vec4(0.0); }
vec4 over(vec4 top, vec4 bottom) { return top + bottom * (1.0 - top.a); }
vec2 frameSize() { return vec2(textureSize(u_input_from, 0)); }`;

function transitionShader(body: string, helpers = ''): string {
  return `${header(['from', 'to'], ['u_system_transitionProgress'])}
${TRANSITION_HELPERS}
${helpers}
void main() {
  float progress = clamp(u_system_transitionProgress, 0.0, 1.0);
${body}
}`;
}

type Direction = 'left' | 'right' | 'up' | 'down';

/** Motion direction in uv (y up). */
const DIRECTION_VECTORS: Readonly<Record<Direction, string>> = {
  left: 'vec2(-1.0, 0.0)',
  right: 'vec2(1.0, 0.0)',
  up: 'vec2(0.0, 1.0)',
  down: 'vec2(0.0, -1.0)',
};

/** The incoming clip moves in the named direction over the outgoing one. */
function slide(direction: Direction): string {
  return `  vec2 dir = ${DIRECTION_VECTORS[direction]};
  float t = easeInOut(progress);
  out_color = over(toAt(v_uv + dir * (1.0 - t)), texture(u_input_from, v_uv));`;
}

/** Both clips move in the named direction, the incoming one pushing the outgoing one out. */
function push(direction: Direction): string {
  return `  vec2 dir = ${DIRECTION_VECTORS[direction]};
  float t = easeInOut(progress);
  out_color = over(toAt(v_uv + dir * (1.0 - t)), fromAt(v_uv - dir * t));`;
}

/** A soft edge moving in the named direction uncovers the incoming clip behind it. */
function wipe(direction: Direction): string {
  return `  vec2 dir = ${DIRECTION_VECTORS[direction]};
  vec2 size = frameSize();
  float q = 0.5 - dot(v_uv - 0.5, dir);
  float e = 0.04 * min(size.x, size.y) / dot(abs(dir), size);
  float edge = mix(1.0 + e, 0.0, easeSine(progress));
  out_color = mix(texture(u_input_from, v_uv), texture(u_input_to, v_uv), smoothstep(edge - e, edge, q));`;
}

/**
 * Both clips scale about the centre at the same pace, an octave over the transition (mirrored past the edges), and
 * crossfade in the middle. Motion blur follows the speed: about half a frame's travel for a half-second transition.
 */
function zoom(sign: 1 | -1): string {
  return `  float e = easeInOut(progress);
  float zoomFrom = exp2(${sign.toFixed(1)} * e);
  float zoomTo = exp2(${sign.toFixed(1)} * (e - 1.0));
  float streak = 0.025 * easeInOutSlope(progress);
  float j = jitter();
  vec4 a = vec4(0.0);
  vec4 b = vec4(0.0);
  for (int i = 0; i < 12; i++) {
    float s = 1.0 - streak * (float(i) + j) / 12.0;
    a += texture(u_input_from, mirrored(0.5 + (v_uv - 0.5) * s / zoomFrom));
    b += texture(u_input_to, mirrored(0.5 + (v_uv - 0.5) * s / zoomTo));
  }
  out_color = mix(a, b, smoothstep(0.35, 0.65, progress)) / 12.0;`;
}

/** Both clips blur towards the middle (separable Gaussian, up to 18 px) while crossfading. */
function blurDissolve(): PassSpec[] {
  const sigma = 'sin(PI * progress) * 18.0 * min(size.x, size.y) / 1080.0';
  const id = (pass: number) => `blur-dissolve:${String(pass)}`;
  const onSource = (body: string) => `${header(['source'], ['u_system_transitionProgress'])}
void main() {
  float progress = clamp(u_system_transitionProgress, 0.0, 1.0);
  vec2 size = vec2(textureSize(u_input_source, 0));
  float sigma = ${sigma};
${body}
}`;
  return [
    {
      id: id(1),
      kind: 'blur-horizontal',
      inputs: [external('from'), external('to')],
      samples: 2 * 49,
      fragmentShader: transitionShader(`  vec2 size = frameSize();
  float sigma = ${sigma};
  vec2 texel = vec2(1.0 / size.x, 0.0);
  vec4 a = gaussian(u_input_from, v_uv, texel, sigma);
  vec4 b = gaussian(u_input_to, v_uv, texel, sigma);
  out_color = mix(a, b, smoothstep(0.2, 0.8, progress));`),
    },
    {
      id: id(2),
      kind: 'blur-horizontal',
      inputs: [fromPass(id(1))],
      samples: 17,
      fragmentShader: onSource(
        '  out_color = gapFill(u_input_source, v_uv, vec2(1.0 / size.x, 0.0), gaussianGap(sigma));',
      ),
    },
    {
      id: id(3),
      kind: 'blur-vertical',
      inputs: [fromPass(id(2))],
      samples: 49,
      fragmentShader: onSource('  out_color = gaussian(u_input_source, v_uv, vec2(0.0, 1.0 / size.y), sigma);'),
    },
    {
      id: id(4),
      kind: 'blur-vertical',
      inputs: [fromPass(id(3))],
      samples: 17,
      fragmentShader: onSource(
        '  out_color = gapFill(u_input_source, v_uv, vec2(0.0, 1.0 / size.y), gaussianGap(sigma));',
      ),
    },
  ];
}

const TRANSITION_SOURCES: Readonly<Partial<Record<VideoTransitionPreset, readonly PassSpec[] | string>>> = {
  'slide-left': slide('left'),
  'slide-right': slide('right'),
  'slide-up': slide('up'),
  'slide-down': slide('down'),
  'push-left': push('left'),
  'push-right': push('right'),
  'push-up': push('up'),
  'push-down': push('down'),
  'wipe-left': wipe('left'),
  'wipe-right': wipe('right'),
  'wipe-up': wipe('up'),
  'wipe-down': wipe('down'),
  // A circle opening from the centre, round on any frame shape.
  iris: `  vec2 size = frameSize();
  float e = 0.012 * min(size.x, size.y);
  float radius = mix(0.0, length(size) * 0.5 + e, easeSine(progress));
  float mask = 1.0 - smoothstep(radius - e, radius, length((v_uv - 0.5) * size));
  out_color = mix(texture(u_input_from, v_uv), texture(u_input_to, v_uv), mask);`,
  // A hand sweeping clockwise from twelve o'clock.
  'clock-wipe': `  vec2 size = frameSize();
  vec2 p = (v_uv - 0.5) * size;
  float angle = atan(p.x, p.y);
  if (angle < 0.0) angle += 2.0 * PI;
  float soft = clamp(0.01 * min(size.x, size.y) / max(length(p), 1.0), 0.0, 0.5);
  float sweep = progress * (2.0 * PI + soft);
  float mask = 1.0 - smoothstep(sweep - soft, sweep, angle);
  out_color = mix(texture(u_input_from, v_uv), texture(u_input_to, v_uv), mask);`,
  'zoom-in': zoom(1),
  'zoom-out': zoom(-1),
  // One full clockwise turn, zooming in a little at the middle where the picture switches; motion blur follows the
  // turning speed (half a frame's travel for a 0.6 s transition).
  spin: `  vec2 size = frameSize();
  float angle = easeInOut(progress) * 2.0 * PI;
  float zoom = 1.0 + 0.25 * sin(PI * progress);
  float arc = 0.17 * easeInOutSlope(progress);
  float j = jitter();
  vec2 p = (v_uv - 0.5) * size / zoom;
  vec4 a = vec4(0.0);
  vec4 b = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    float turn = angle + arc * ((float(i) + j) / 16.0 - 0.5);
    float c = cos(turn);
    float s = sin(turn);
    vec2 uv = mirrored(mat2(c, s, -s, c) * p / size + 0.5);
    a += texture(u_input_from, uv);
    b += texture(u_input_to, uv);
  }
  out_color = mix(a, b, smoothstep(0.42, 0.58, progress)) / 16.0;`,
  // Cells grow to 80 px at the middle, where the picture switches, then shrink again.
  pixelate: `  vec2 size = frameSize();
  float d = 1.0 - abs(2.0 * progress - 1.0);
  float block = floor(mix(1.0, 80.0 * min(size.x, size.y) / 1080.0, smoothstep(0.0, 1.0, d)));
  vec2 uv = v_uv;
  if (block > 1.0) uv = (size * 0.5 + (floor((v_uv * size - size * 0.5) / block) + 0.5) * block) / size;
  out_color = mix(texture(u_input_from, uv), texture(u_input_to, uv), smoothstep(0.4, 0.6, progress));`,
  // Torn rows, displaced blocks, split colour and rows of the other clip, from a seed that steps with progress.
  glitch: `  float strength = max(sin(PI * progress), 0.0);
  float frame = floor(progress * 24.0);
  float rows = floor(mix(6.0, 30.0, hash(vec2(frame, 0.0), 0.0, 1u)));
  float row = floor((1.0 - v_uv.y) * rows);
  vec2 rowCell = vec2(row, frame);
  float shift = (hash(rowCell, 0.0, 2u) - 0.5) * 0.3 * strength * step(1.0 - 0.5 * strength, hash(rowCell, 0.0, 3u));
  vec2 blockCell = floor(v_uv * vec2(16.0, 9.0) * mix(1.0, 3.0, hash(vec2(frame, 1.0), 0.0, 4u)));
  vec2 blockShift = vec2(0.0);
  if (hash(blockCell + frame * 7.0, 0.0, 5u) > 1.0 - 0.2 * strength) {
    blockShift = (vec2(hash(blockCell, frame, 6u), hash(blockCell, frame, 7u)) - 0.5) * 0.12 * strength;
  }
  vec2 uv = v_uv + vec2(shift, 0.0) + blockShift;
  uv.x = fract(uv.x);
  uv.y = clamp(uv.y, 0.0, 1.0);
  bool incoming = progress >= 0.5;
  if (hash(rowCell, 0.0, 8u) > 1.0 - 0.35 * strength) incoming = !incoming;
  vec2 split = vec2(0.015 * strength, 0.0);
  vec4 r = incoming ? texture(u_input_to, uv + split) : texture(u_input_from, uv + split);
  vec4 g = incoming ? texture(u_input_to, uv) : texture(u_input_from, uv);
  vec4 b = incoming ? texture(u_input_to, uv - split) : texture(u_input_from, uv - split);
  out_color = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));`,
  'blur-dissolve': blurDissolve(),
};

/** Material id of a studio transition. */
export function studioTransitionMaterialId(preset: VideoTransitionPreset): string {
  return `studio-transition-${preset}`;
}

/** Programs for the transitions introduced with the catalog, by preset. */
export function studioTransitionPrograms(): Readonly<Partial<Record<VideoTransitionPreset, WebGl2MaterialProgram>>> {
  return Object.fromEntries(
    Object.entries(TRANSITION_SOURCES).map(([preset, source]) => {
      const id = studioTransitionMaterialId(preset as VideoTransitionPreset);
      const passes: readonly PassSpec[] =
        typeof source === 'string'
          ? [{ id, inputs: [external('from'), external('to')], fragmentShader: transitionShader(source), samples: 2 }]
          : source;
      return [preset, program(id, ['from', 'to'], [PROGRESS_UNIFORM], passes)];
    }),
  );
}
