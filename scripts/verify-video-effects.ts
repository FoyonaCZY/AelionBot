// Renders every Video Studio effect and transition with the real WebGL2 programs in a hidden Electron window, the way
// the renderer does (premultiplied RGBA8 textures, y-up uv, multi-pass), and writes labelled contact sheets to
// output/video-effects/ for a person to look at. Fails on a shader that doesn't compile or link, and on renders that
// come out blank, unchanged, opaque where they should key, not premultiplied, or off at a transition's ends.
//   node --import tsx scripts/verify-video-effects.ts
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { WebGl2MaterialProgram } from '@aelionsdk/material-compiler';
import type { IrMaterialDefinition } from '@aelionsdk/render-ir';
import { migrationMaterialPackage, RuntimeMaterialRegistry } from '@aelionsdk/sdk';
import {
  effectMaterialSpec,
  registerBuiltinVideoMaterials,
  VIDEO_TRANSITION_PRESETS,
} from '../electron/core/video/video-presets';
import type { VideoEffectPreset } from '../shared/types/video-studio-types';
import { VIDEO_EFFECTS, VIDEO_TRANSITIONS } from '../shared/video/video-effects-catalog';

type ImageName = 'photo' | 'photoB' | 'green' | 'pip';

interface Expect {
  /** Differs from its input. */
  changes?: boolean;
  /** Keeps the input's alpha (no keying). */
  keepsAlpha?: boolean;
  /** Some of the picture keyed out, some kept. */
  keys?: boolean;
  /** Output is valid premultiplied colour and transparent pixels stay clear. */
  premultiplied?: boolean;
  /** Matches this input (transition ends). */
  equals?: ImageName;
}

interface RenderJob {
  label: string;
  sheet: string;
  program?: string;
  width: number;
  height: number;
  inputs: Record<string, ImageName>;
  parameters: Record<string, number>;
  progress?: number;
  /** Size on the sheet; a larger render shows the part around `focus` at 1:1. */
  cell: { width: number; height: number };
  /** Centre of what is shown, in 0..1 with y down. */
  focus?: [number, number];
  /** Not drawn on a sheet. */
  hidden?: boolean;
  expect: Expect;
}

interface RenderStats {
  meanAlpha: number;
  sourceAlpha: number;
  diff: number;
  invalidPremultiplied: number;
  leak: number;
  luma: number;
  spread: number;
}

interface PageResult {
  errors: Array<{ program: string; pass: string; log: string }>;
  stats: Array<RenderStats | { error: string }>;
  sheets: Record<string, string>;
}

const root = resolve(import.meta.dirname, '..');
const outDir = join(root, 'output', 'video-effects');
const EFFECT_SIZE = { width: 640, height: 360 };
/** Detail renders: a 1080p frame, shown at 1:1 around a point with edges, stripes and skin. */
const DETAIL_SIZE = { width: 1920, height: 1080 };
const DETAIL_FOCUS: [number, number] = [0.55, 0.6];
const TRANSITION_SIZE = { width: 480, height: 270 };

// --- Programs -----------------------------------------------------------------------------------------------------

const registry = new RuntimeMaterialRegistry();
registerBuiltinVideoMaterials(registry);
const programs: Record<string, WebGl2MaterialProgram> = {};

function programId(definition: IrMaterialDefinition, parameters: Record<string, number> = {}): string {
  const id = `${definition.packageId}/${definition.materialId}`;
  if (!programs[id]) {
    const program = registry.resolveProgram(definition, parameters);
    if (!program) throw new Error(`No program registered for ${id}`);
    programs[id] = program;
  }
  return id;
}

// Older slides are still registered; make sure they compile too.
for (const materialId of ['diffusion-slide-from-left', 'diffusion-slide-from-right']) {
  programId({ ...migrationMaterialPackage, materialId });
}

// --- Jobs ---------------------------------------------------------------------------------------------------------

const jobs: RenderJob[] = [];
/** Migration programs and compiled graphs that don't keep colour within alpha on transparent pictures. */
const LEGACY_UNSAFE = new Set<VideoEffectPreset>(['brightness', 'saturate', 'sepia', 'grayscale', 'warm-film']);

function original(sheet: string, image: ImageName, label = 'original', detail = false) {
  jobs.push({
    label,
    sheet,
    ...(detail ? DETAIL_SIZE : EFFECT_SIZE),
    cell: EFFECT_SIZE,
    ...(detail ? { focus: DETAIL_FOCUS } : {}),
    inputs: { source: image },
    parameters: {},
    expect: {},
  });
}

function effect(
  sheet: string,
  preset: VideoEffectPreset,
  variant: string,
  params: Record<string, number> = {},
  options: { image?: ImageName; detail?: boolean; expect?: Expect; intensity?: number } = {},
) {
  const spec = effectMaterialSpec(preset, { params, intensity: options.intensity, width: 1920, height: 1080 });
  const parameters = spec.parameters as Record<string, number>;
  jobs.push({
    label: variant ? `${preset} · ${variant}` : preset,
    sheet,
    program: programId(spec.definition, parameters),
    ...(options.detail ? DETAIL_SIZE : EFFECT_SIZE),
    cell: EFFECT_SIZE,
    ...(options.detail ? { focus: DETAIL_FOCUS } : {}),
    inputs: { source: options.image ?? 'photo' },
    parameters,
    expect: options.expect ?? { changes: true, keepsAlpha: true, premultiplied: !LEGACY_UNSAFE.has(preset) },
  });
}

// Looks
original('1-looks', 'photo');
for (const preset of [
  'warm-film',
  'cinematic',
  'teal-orange',
  'bleach-bypass',
  'vintage',
  'cool',
  'noir',
  'faded',
  'soft-glow',
  'grayscale',
  'sepia',
  'invert',
] as const) {
  effect('1-looks', preset, '');
}
effect('1-looks', 'teal-orange', 'intensity 0.5', {}, { intensity: 0.5 });
effect('1-looks', 'vintage', 'intensity 0.5', {}, { intensity: 0.5 });

// Colour
original('2-color', 'photo');
for (const [variant, params] of [
  ['exposure +1 EV', { exposure: 1 }],
  ['exposure −1.5 EV', { exposure: -1.5 }],
  ['contrast +70', { contrast: 70 }],
  ['contrast −70', { contrast: -70 }],
  ['highlights −100 shadows +100', { highlights: -100, shadows: 100 }],
  ['highlights +100 shadows −100', { highlights: 100, shadows: -100 }],
  ['temperature +70', { temperature: 70 }],
  ['temperature −70', { temperature: -70 }],
  ['tint +70', { tint: 70 }],
  ['saturation −100', { saturation: -100 }],
  ['saturation +80', { saturation: 80 }],
  ['vibrance +100', { vibrance: 100 }],
] as const) {
  effect('2-color', 'color-adjust', variant, params);
}
effect('2-color', 'color-adjust', 'defaults (no change)', {}, { expect: { keepsAlpha: true, premultiplied: true } });
effect('2-color', 'color-balance', 'shadows teal, highlights orange', {
  shadowsHue: 190,
  shadowsAmount: 80,
  highlightsHue: 35,
  highlightsAmount: 80,
});
effect('2-color', 'color-balance', 'midtones magenta 80', { midtonesHue: 300, midtonesAmount: 80 });
effect('2-color', 'brightness', '');
effect('2-color', 'contrast', '');
effect('2-color', 'saturate', '');
effect('2-color', 'hue-rotate', '30°');
effect('2-color', 'hue-rotate', '120°', { value: 120 });

// Blur and detail
original('3-blur', 'photo');
effect('3-blur', 'blur', '8 px', {});
effect('3-blur', 'blur', '32 px', { value: 32 });
effect('3-blur', 'blur', '64 px', { value: 64 });
effect('3-blur', 'directional-blur', '20 px 0°');
effect('3-blur', 'directional-blur', '100 px 45°', { amount: 100, angle: 45 });
effect('3-blur', 'zoom-blur', '30 centre');
effect('3-blur', 'zoom-blur', '80 at (0.3, 0.35)', { amount: 80, centerX: 0.3, centerY: 0.35 });
original('3-blur', 'photo', 'original (1080p, 1:1)', true);
effect('3-blur', 'sharpen', '50 r1 (1080p, 1:1)', {}, { detail: true });
effect('3-blur', 'sharpen', '200 r2 (1080p, 1:1)', { amount: 200, radius: 2 }, { detail: true });
effect('3-blur', 'blur', '64 px (1080p, 1:1)', { value: 64 }, { detail: true });

// Stylize
original('4-stylize', 'photo');
effect('4-stylize', 'vignette', '50 size 50 soft 50');
effect('4-stylize', 'vignette', '100 size 20 soft 20', { amount: 100, size: 20, softness: 20 });
effect('4-stylize', 'vignette', '−80 (white)', { amount: -80 });
effect('4-stylize', 'grain', '25 size 1.5 (1080p, 1:1)', {}, { detail: true });
effect('4-stylize', 'grain', '60 size 4 (1080p, 1:1)', { amount: 60, size: 4 }, { detail: true });
effect('4-stylize', 'grain', '60 size 4 seed 7 (1080p, 1:1)', { amount: 60, size: 4, seed: 7 }, { detail: true });
effect('4-stylize', 'pixelate', '16 px');
effect('4-stylize', 'pixelate', '60 px', { size: 60 });
effect('4-stylize', 'rgb-split', '6 px 0° (1080p, 1:1)', {}, { detail: true });
effect('4-stylize', 'rgb-split', '30 px 90°', { amount: 30, angle: 90 });
effect('4-stylize', 'posterize', '6 levels');
effect('4-stylize', 'posterize', '3 levels', { levels: 3 });
effect('4-stylize', 'flip', 'horizontal');
effect('4-stylize', 'flip', 'vertical', { horizontal: 0, vertical: 1 });
effect('4-stylize', 'flip', 'both', { horizontal: 1, vertical: 1 });

// Keys
const keyed: Expect = { changes: true, keys: true, premultiplied: true };
original('5-keys', 'green', 'green screen');
effect('5-keys', 'chroma-key', 'defaults', {}, { image: 'green', expect: keyed });
effect('5-keys', 'chroma-key', 'spill 0', { spill: 0 }, { image: 'green', expect: keyed });
effect('5-keys', 'chroma-key', 'spill 100', { spill: 100 }, { image: 'green', expect: keyed });
effect(
  '5-keys',
  'chroma-key',
  'picked key 46,170,64',
  { keyR: 46, keyG: 170, keyB: 64 },
  { image: 'green', expect: keyed },
);
effect(
  '5-keys',
  'chroma-key',
  'similarity 75 (too much)',
  { similarity: 75 },
  { image: 'green', expect: { changes: true } },
);
original('5-keys', 'photo', 'photo');
effect('5-keys', 'luma-key', 'threshold 20', {}, { expect: keyed });
effect('5-keys', 'luma-key', 'threshold 70 invert', { threshold: 70, invert: 1 }, { expect: keyed });

// Transparent picture: every studio effect must keep transparent pixels clear and colour premultiplied.
original('6-alpha', 'pip', 'transparent item');
for (const spec of VIDEO_EFFECTS) {
  if (LEGACY_UNSAFE.has(spec.id)) continue;
  const keys = spec.category === 'key';
  const spreads = ['blur', 'directional-blur', 'zoom-blur', 'pixelate', 'rgb-split', 'soft-glow', 'flip'].includes(
    spec.id,
  );
  const params: Record<string, number> =
    spec.id === 'color-adjust'
      ? { exposure: 1, contrast: 40, saturation: 50 }
      : spec.id === 'color-balance'
        ? { shadowsAmount: 80, highlightsAmount: 80 }
        : spec.id === 'chroma-key'
          ? { keyR: 230, keyG: 60, keyB: 60 }
          : {};
  effect('6-alpha', spec.id, 'on transparent', params, {
    image: 'pip',
    expect: { premultiplied: true, keepsAlpha: !keys && !spreads },
  });
}

// Transitions
VIDEO_TRANSITIONS.forEach((spec, index) => {
  const program = programId(VIDEO_TRANSITION_PRESETS[spec.id].definition);
  const sheet = `7-transitions-${Math.floor(index / 8) + 1}`;
  for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
    const end = progress === 0 ? 'photo' : progress === 1 ? 'photoB' : undefined;
    jobs.push({
      label: `${spec.id} · ${progress}`,
      sheet,
      program,
      ...TRANSITION_SIZE,
      cell: TRANSITION_SIZE,
      inputs: { from: 'photo', to: 'photoB' },
      parameters: {},
      progress,
      hidden: end !== undefined,
      expect: end ? { equals: end } : { keepsAlpha: true, premultiplied: true, changes: progress === 0.5 },
    });
  }
});

// --- Page (runs in the hidden window) -----------------------------------------------------------------------------

async function runInPage(input: {
  programs: Record<string, WebGl2MaterialProgram>;
  jobs: RenderJob[];
}): Promise<PageResult> {
  const VERTEX = `#version 300 es
in vec2 a_position;
in vec2 a_uv;
out vec2 v_uv;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  v_uv = a_uv;
}`;
  const COPY = `#version 300 es
precision highp float;
uniform sampler2D u_input_source;
in vec2 v_uv;
out vec4 out_color;
void main() { out_color = texture(u_input_source, v_uv); }`;

  // Test pictures --------------------------------------------------------------------------------------------------
  function paint(name: string, width: number, height: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext('2d')!;
    const W = width;
    const H = height;
    const u = (x: number) => x * W;
    const v = (y: number) => y * H;
    if (name === 'photo') {
      const sky = g.createLinearGradient(0, 0, 0, v(0.6));
      sky.addColorStop(0, '#2f63ad');
      sky.addColorStop(1, '#b7d3ec');
      g.fillStyle = sky;
      g.fillRect(0, 0, W, H);
      const sun = g.createRadialGradient(u(0.48), v(0.16), 0, u(0.48), v(0.16), u(0.09));
      sun.addColorStop(0, '#fffbe8');
      sun.addColorStop(0.45, '#ffe49a');
      sun.addColorStop(1, 'rgba(255,228,154,0)');
      g.fillStyle = sun;
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#4f8a3c';
      g.beginPath();
      g.ellipse(u(0.18), v(0.82), u(0.42), v(0.36), 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#2f5f2a';
      g.beginPath();
      g.ellipse(u(0.52), v(0.92), u(0.4), v(0.33), 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#7a5434';
      g.fillRect(0, v(0.9), W, v(0.1));
      // A person: skin, dark hair, red shirt.
      g.fillStyle = '#b8282e';
      g.beginPath();
      g.ellipse(u(0.3), v(0.86), u(0.075), v(0.2), 0, Math.PI, 0);
      g.fill();
      g.fillStyle = '#e2ad8d';
      g.beginPath();
      g.ellipse(u(0.3), v(0.5), u(0.042), v(0.1), 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#2a1c14';
      g.beginPath();
      g.ellipse(u(0.3), v(0.43), u(0.045), v(0.05), 0, Math.PI, 0);
      g.fill();
      // A big "A" to read orientation.
      g.fillStyle = '#ffffff';
      g.font = `bold ${Math.round(H * 0.2)}px Helvetica, Arial, sans-serif`;
      g.textBaseline = 'top';
      g.fillText('A', u(0.03), v(0.03));
      // Charts on the right: colour bars, grey ramp, fine detail.
      const bars = ['#ffffff', '#ffff00', '#00ffff', '#00ff00', '#ff00ff', '#ff0000', '#0000ff'];
      const x0 = u(0.62);
      const bw = (W - x0) / bars.length;
      bars.forEach((color, i) => {
        g.fillStyle = color;
        g.fillRect(x0 + i * bw, 0, Math.ceil(bw), v(0.4));
      });
      const ramp = g.createLinearGradient(x0, 0, W, 0);
      ramp.addColorStop(0, '#000000');
      ramp.addColorStop(1, '#ffffff');
      g.fillStyle = ramp;
      g.fillRect(x0, v(0.4), W - x0, v(0.18));
      g.fillStyle = '#101010';
      g.fillRect(x0, v(0.58), W - x0, v(0.42));
      g.fillStyle = '#f0f0f0';
      for (let x = x0 + 4; x < x0 + (W - x0) * 0.45; x += 4) g.fillRect(Math.round(x), v(0.62), 2, v(0.16));
      for (let y = v(0.62); y < v(0.78); y += 4) g.fillRect(x0 + (W - x0) * 0.5, Math.round(y), (W - x0) * 0.45, 2);
      g.font = `${Math.round(H * 0.06)}px Helvetica, Arial, sans-serif`;
      g.fillText('Aelion 0123', x0 + 6, v(0.83));
    } else if (name === 'photoB') {
      const bg = g.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#5b1f6e');
      bg.addColorStop(0.55, '#d1495b');
      bg.addColorStop(1, '#f4a259');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
      g.strokeStyle = 'rgba(20,10,30,0.55)';
      g.lineWidth = Math.max(1, H / 180);
      for (let x = 0; x <= W; x += W / 12) {
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x, H);
        g.stroke();
      }
      for (let y = 0; y <= H; y += H / 7) {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(W, y);
        g.stroke();
      }
      g.fillStyle = '#1e88e5';
      g.beginPath();
      g.arc(u(0.72), v(0.62), H * 0.22, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ffffff';
      g.font = `bold ${Math.round(H * 0.45)}px Helvetica, Arial, sans-serif`;
      g.textBaseline = 'middle';
      g.fillText('B', u(0.14), v(0.5));
    } else if (name === 'green') {
      const screen = g.createRadialGradient(u(0.5), v(0.4), 0, u(0.5), v(0.5), u(0.7));
      screen.addColorStop(0, '#3fd25a');
      screen.addColorStop(1, '#159a35');
      g.fillStyle = screen;
      g.fillRect(0, 0, W, H);
      // Subject with a little green spill on its outline.
      g.save();
      g.shadowColor = 'rgba(60,200,80,0.8)';
      g.shadowBlur = H / 60;
      g.fillStyle = '#2b4c9b';
      g.beginPath();
      g.ellipse(u(0.5), v(1.02), u(0.17), v(0.42), 0, Math.PI, 0);
      g.fill();
      g.fillStyle = '#e0aa86';
      g.beginPath();
      g.ellipse(u(0.5), v(0.42), u(0.065), v(0.15), 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#3a2516';
      g.beginPath();
      g.ellipse(u(0.5), v(0.33), u(0.07), v(0.08), 0, Math.PI, 0);
      g.fill();
      g.fillStyle = '#f2c230';
      g.beginPath();
      g.arc(u(0.76), v(0.7), H * 0.09, 0, Math.PI * 2);
      g.fill();
      g.restore();
      g.fillStyle = '#ffffff';
      g.font = `bold ${Math.round(H * 0.08)}px Helvetica, Arial, sans-serif`;
      g.textBaseline = 'middle';
      g.textAlign = 'center';
      g.fillText('KEY', u(0.5), v(0.82));
    } else if (name === 'pip') {
      g.clearRect(0, 0, W, H);
      const card = g.createLinearGradient(u(0.2), 0, u(0.8), 0);
      card.addColorStop(0, '#e63946');
      card.addColorStop(0.5, '#f1c453');
      card.addColorStop(1, '#2a9d8f');
      g.fillStyle = card;
      g.beginPath();
      g.roundRect(u(0.2), v(0.25), u(0.6), v(0.5), H * 0.06);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.beginPath();
      g.arc(u(0.5), v(0.5), H * 0.12, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#111111';
      g.font = `bold ${Math.round(H * 0.1)}px Helvetica, Arial, sans-serif`;
      g.textBaseline = 'middle';
      g.textAlign = 'center';
      g.fillText('PiP', u(0.5), v(0.5));
    }
    return canvas;
  }

  // GPU ------------------------------------------------------------------------------------------------------------
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false })!;
  if (!gl) throw new Error('WebGL2 is unavailable');
  const errors: PageResult['errors'] = [];
  const programCache = new Map<string, WebGLProgram | null>();

  function shader(type: number, source: string): WebGLShader | string {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return gl.getShaderInfoLog(s) || 'compile failed';
    return s;
  }

  function link(owner: string, pass: string, fragment: string): WebGLProgram | null {
    if (programCache.has(fragment)) return programCache.get(fragment)!;
    const vs = shader(gl.VERTEX_SHADER, VERTEX);
    const fs = shader(gl.FRAGMENT_SHADER, fragment);
    let result: WebGLProgram | null = null;
    if (typeof vs === 'string' || typeof fs === 'string') {
      const lines = fragment.split('\n').map((line, i) => `${String(i + 1).padStart(4)}: ${line}`);
      errors.push({ program: owner, pass, log: `${typeof fs === 'string' ? fs : vs}\n${lines.join('\n')}` });
    } else {
      const p = gl.createProgram()!;
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        errors.push({ program: owner, pass, log: gl.getProgramInfoLog(p) || 'link failed' });
      } else {
        result = p;
      }
    }
    programCache.set(fragment, result);
    return result;
  }

  const positions = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, positions);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const uvs = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, uvs);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);

  function texture(): WebGLTexture {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  const images = new Map<string, WebGLTexture>();
  function image(name: string, width: number, height: number): WebGLTexture {
    const key = `${name}@${width}x${height}`;
    let t = images.get(key);
    if (!t) {
      t = texture();
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paint(name, width, height));
      images.set(key, t);
    }
    return t;
  }

  interface Target {
    texture: WebGLTexture;
    framebuffer: WebGLFramebuffer;
  }
  function target(width: number, height: number): Target {
    const t = texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { texture: t, framebuffer };
  }

  function draw(
    program: WebGLProgram,
    inputs: Array<{ sampler: string; texture: WebGLTexture }>,
    uniforms: WebGl2MaterialProgram['uniforms'],
    values: { parameters: Record<string, number>; systems: Record<string, number> },
    out: Target,
    width: number,
    height: number,
  ) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.framebuffer);
    gl.useProgram(program);
    for (const [name, buffer] of [
      ['a_position', positions],
      ['a_uv', uvs],
    ] as const) {
      const location = gl.getAttribLocation(program, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
    }
    inputs.forEach((input, index) => {
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.bindTexture(gl.TEXTURE_2D, input.texture);
      gl.uniform1i(gl.getUniformLocation(program, `u_input_${input.sampler}`), index);
    });
    for (const uniform of uniforms) {
      const value =
        uniform.source.kind === 'parameter' ? values.parameters[uniform.source.id] : values.systems[uniform.source.id];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`Uniform ${uniform.source.id} must be a finite number`);
      }
      gl.uniform1f(gl.getUniformLocation(program, uniform.name), value);
    }
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  function run(
    id: string,
    spec: WebGl2MaterialProgram,
    externals: Record<string, WebGLTexture>,
    values: { parameters: Record<string, number>; systems: Record<string, number> },
    width: number,
    height: number,
  ): Target {
    const passes = spec.passes ?? [
      {
        id: 'main',
        inputs: spec.inputPorts.map((port) => ({
          sampler: port.replace(/[^a-zA-Z0-9_]/g, '_'),
          source: { kind: 'external' as const, port },
        })),
        uniforms: spec.uniforms,
        fragmentShader: spec.fragmentShader,
      },
    ];
    const outputs = new Map<string, Target>();
    let last: Target | undefined;
    for (const pass of passes) {
      const program = link(id, pass.id, pass.fragmentShader);
      if (!program) throw new Error(`${id} ${pass.id} did not compile`);
      const inputs = pass.inputs.map((input) => {
        const t =
          input.source.kind === 'external' ? externals[input.source.port] : outputs.get(input.source.passId)?.texture;
        if (!t) throw new Error(`${id} ${pass.id} is missing ${input.sampler}`);
        return { sampler: input.sampler, texture: t };
      });
      const out = target(width, height);
      draw(program, inputs, pass.uniforms, values, out, width, height);
      outputs.set(pass.id, out);
      last = out;
    }
    return last!;
  }

  function read(t: Target, width: number, height: number): Uint8Array {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.framebuffer);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  }

  function copyOf(name: string, width: number, height: number): Uint8Array {
    const program = link('copy', 'copy', COPY)!;
    const out = target(width, height);
    draw(
      program,
      [{ sampler: 'source', texture: image(name, width, height) }],
      [],
      { parameters: {}, systems: {} },
      out,
      width,
      height,
    );
    return read(out, width, height);
  }

  // Compile everything first so every broken shader is reported.
  for (const [id, spec] of Object.entries(input.programs)) {
    for (const pass of spec.passes ?? [{ id: 'main', fragmentShader: spec.fragmentShader }]) {
      link(id, pass.id, pass.fragmentShader);
    }
  }

  // Render ---------------------------------------------------------------------------------------------------------
  const stats: PageResult['stats'] = [];
  const rendered: Array<{ job: RenderJob; pixels: Uint8Array }> = [];
  for (const job of input.jobs) {
    try {
      const { width, height } = job;
      const reference = copyOf(job.inputs.source ?? job.inputs.from, width, height);
      let pixels: Uint8Array;
      if (job.program) {
        const externals = Object.fromEntries(
          Object.entries(job.inputs).map(([port, name]) => [port, image(name, width, height)]),
        );
        const out = run(
          job.program,
          input.programs[job.program],
          externals,
          { parameters: job.parameters, systems: { transitionProgress: job.progress ?? 0, qualityScale: 1 } },
          width,
          height,
        );
        pixels = read(out, width, height);
      } else {
        pixels = reference;
      }
      const compare = job.expect.equals ? copyOf(job.expect.equals, width, height) : reference;
      let alpha = 0;
      let sourceAlpha = 0;
      let diff = 0;
      let invalid = 0;
      let leak = 0;
      let lumaSum = 0;
      let lumaSq = 0;
      const count = width * height;
      for (let i = 0; i < pixels.length; i += 4) {
        const a = pixels[i + 3];
        alpha += a;
        sourceAlpha += reference[i + 3];
        diff +=
          Math.abs(pixels[i] - compare[i]) +
          Math.abs(pixels[i + 1] - compare[i + 1]) +
          Math.abs(pixels[i + 2] - compare[i + 2]) +
          Math.abs(a - compare[i + 3]);
        const max = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
        if (max > a + 2) invalid += 1;
        if (reference[i + 3] === 0 && a === 0) leak = Math.max(leak, max);
        const y = (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255;
        lumaSum += y;
        lumaSq += y * y;
      }
      const luma = lumaSum / count;
      stats.push({
        meanAlpha: alpha / count / 255,
        sourceAlpha: sourceAlpha / count / 255,
        diff: diff / count / 4 / 255,
        invalidPremultiplied: invalid / count,
        leak,
        luma,
        spread: Math.sqrt(Math.max(0, lumaSq / count - luma * luma)),
      });
      rendered.push({ job, pixels });
    } catch (error) {
      stats.push({ error: String(error instanceof Error ? error.message : error) });
    }
  }

  // Contact sheets -------------------------------------------------------------------------------------------------
  const sheets: Record<string, string> = {};
  const bySheet = new Map<string, Array<{ job: RenderJob; pixels: Uint8Array }>>();
  for (const entry of rendered) {
    if (entry.job.hidden) continue;
    const list = bySheet.get(entry.job.sheet) ?? [];
    list.push(entry);
    bySheet.set(entry.job.sheet, list);
  }
  const LABEL = 22;
  const GAP = 8;
  for (const [name, entries] of bySheet) {
    const cellW = entries[0].job.cell.width;
    const cellH = entries[0].job.cell.height;
    const columns = 3;
    const rows = Math.ceil(entries.length / columns);
    const sheet = document.createElement('canvas');
    sheet.width = columns * cellW + (columns + 1) * GAP;
    sheet.height = rows * (cellH + LABEL) + (rows + 1) * GAP;
    const g = sheet.getContext('2d')!;
    g.fillStyle = '#202124';
    g.fillRect(0, 0, sheet.width, sheet.height);
    entries.forEach(({ job, pixels }, index) => {
      const { width, height } = job;
      const x = GAP + (index % columns) * (cellW + GAP);
      const y = GAP + Math.floor(index / columns) * (cellH + LABEL + GAP);
      // Premultiplied result over a checkerboard, rows flipped (GL reads bottom-up).
      const data = new ImageData(width, height);
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          const src = ((height - 1 - row) * width + col) * 4;
          const dst = (row * width + col) * 4;
          const check = ((row >> 3) + (col >> 3)) % 2 === 0 ? 205 : 150;
          const a = pixels[src + 3] / 255;
          for (let c = 0; c < 3; c++) data.data[dst + c] = Math.min(255, pixels[src + c] + check * (1 - a));
          data.data[dst + 3] = 255;
        }
      }
      const cell = document.createElement('canvas');
      cell.width = width;
      cell.height = height;
      cell.getContext('2d')!.putImageData(data, 0, 0);
      if (job.focus) {
        const sx = Math.max(0, Math.min(width - cellW, job.focus[0] * width - cellW / 2));
        const sy = Math.max(0, Math.min(height - cellH, job.focus[1] * height - cellH / 2));
        g.drawImage(cell, sx, sy, cellW, cellH, x, y + LABEL, cellW, cellH);
      } else {
        g.drawImage(cell, x, y + LABEL, cellW, cellH);
      }
      g.fillStyle = '#e8eaed';
      g.font = '14px Menlo, monospace';
      g.textBaseline = 'middle';
      g.fillText(job.label, x + 2, y + LABEL / 2);
    });
    sheets[name] = sheet.toDataURL('image/png');
  }
  return { errors, stats, sheets };
}

// --- Electron -----------------------------------------------------------------------------------------------------

const MAIN = `import { app, BrowserWindow } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.argv.at(-1);
app.setPath('userData', join(dir, 'user-data'));
const timer = setTimeout(() => { console.error('Timed out'); app.exit(3); }, 120000);
app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    width: 640,
    height: 480,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  window.webContents.on('console-message', (event) => console.log('[page]', event.message));
  await window.loadFile(join(dir, 'page.html'));
  const result = await window.webContents.executeJavaScript('window.verify()', true);
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result));
  clearTimeout(timer);
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
`;

function check(job: RenderJob, stats: RenderStats | { error: string }): string[] {
  if ('error' in stats) return [stats.error];
  const problems: string[] = [];
  const { expect } = job;
  if (expect.equals && stats.diff > 1.5 / 255)
    problems.push(`differs from ${expect.equals} by ${stats.diff.toFixed(4)}`);
  if (expect.changes && stats.diff < 0.002) problems.push(`looks unchanged (diff ${stats.diff.toFixed(4)})`);
  if (expect.keepsAlpha && Math.abs(stats.meanAlpha - stats.sourceAlpha) > 0.01) {
    problems.push(`alpha ${stats.meanAlpha.toFixed(3)} vs ${stats.sourceAlpha.toFixed(3)}`);
  }
  if (expect.keys && (stats.meanAlpha > 0.95 || stats.meanAlpha < 0.05)) {
    problems.push(`keys ${((1 - stats.meanAlpha) * 100).toFixed(1)}% of the picture`);
  }
  if (expect.premultiplied && stats.invalidPremultiplied > 0) {
    problems.push(`${(stats.invalidPremultiplied * 100).toFixed(2)}% of pixels have colour above alpha`);
  }
  if (expect.premultiplied && stats.leak > 0) problems.push(`transparent pixels got colour (${stats.leak})`);
  const picture = job.inputs.source;
  if (picture && picture !== 'pip' && stats.meanAlpha > 0.5 && (stats.spread < 0.01 || stats.luma < 0.01)) {
    problems.push(`blank (luma ${stats.luma.toFixed(3)}, spread ${stats.spread.toFixed(3)})`);
  }
  return problems;
}

function main() {
  const work = mkdtempSync(join(tmpdir(), 'aelion-video-effects-'));
  try {
    const page = `var __name = (fn) => fn;
window.verify = () => (${runInPage.toString()})(${JSON.stringify({ programs, jobs })});`;
    writeFileSync(join(work, 'page.js'), page);
    writeFileSync(join(work, 'page.html'), '<!doctype html><meta charset="utf-8"><script src="page.js"></script>');
    writeFileSync(join(work, 'main.mjs'), MAIN);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const electron = createRequire(import.meta.url)('electron') as string;
    const run = spawnSync(electron, [join(work, 'main.mjs'), work], { env, encoding: 'utf8', timeout: 150_000 });
    if (run.status !== 0) {
      process.stdout.write(run.stdout ?? '');
      process.stderr.write(run.stderr ?? '');
      throw new Error(`Electron exited with ${String(run.status ?? run.signal)}`);
    }
    const result = JSON.parse(readFileSync(join(work, 'result.json'), 'utf8')) as PageResult;
    mkdirSync(outDir, { recursive: true });
    for (const [name, dataUrl] of Object.entries(result.sheets)) {
      const file = join(outDir, `${name}.png`);
      writeFileSync(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
      console.log(`wrote ${file}`);
    }
    for (const error of result.errors) console.error(`\nSHADER ${error.program} (${error.pass}):\n${error.log}`);
    let failures = result.errors.length;
    jobs.forEach((job, index) => {
      const stats = result.stats[index];
      const problems = check(job, stats);
      const summary =
        'error' in stats
          ? ''
          : `diff ${stats.diff.toFixed(3)} alpha ${stats.meanAlpha.toFixed(3)} luma ${stats.luma.toFixed(3)}`;
      if (problems.length > 0) failures += 1;
      console.log(`${problems.length > 0 ? 'FAIL' : 'ok  '} ${job.label.padEnd(44)} ${summary} ${problems.join('; ')}`);
    });
    console.log(
      `\n${Object.keys(programs).length} programs, ${jobs.length} renders, ${failures} failure${failures === 1 ? '' : 's'}`,
    );
    if (failures > 0) process.exitCode = 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main();
