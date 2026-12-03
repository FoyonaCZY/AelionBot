// Built-in Video Studio transitions and effects: which material implements each catalog preset, the parameters an
// effect gets, and registering every program. Programs for the newer presets live in video-shaders.ts.
// Keep browser-safe (no Node built-ins) so both the hidden video engine and the preview player iframe can import it.
import type { JsonObject } from '@aelionsdk/core';
import {
  compileMaterialGraphToWebGl2,
  type MaterialGraph,
  type WebGl2MaterialProgram,
} from '@aelionsdk/material-compiler';
import type { IrMaterialDefinition } from '@aelionsdk/render-ir';
import { installMigrationMaterials, migrationMaterialPackage, type MigrationMaterialRegistry } from '@aelionsdk/sdk';
import type { VideoEffectPreset, VideoTransitionPreset } from '../../../shared/types/video-studio-types';
import {
  VIDEO_EFFECTS,
  VIDEO_TRANSITIONS,
  videoEffectParams,
  videoEffectSpec,
} from '../../../shared/video/video-effects-catalog';
import {
  migrationOverridePrograms,
  studioEffectMaterialId,
  studioEffectPrograms,
  studioTransitionMaterialId,
  studioTransitionPrograms,
} from './video-shaders';

const STUDIO_INTEGRITY = `sha256:${'ab'.repeat(32)}` as const;

const STUDIO_MATERIAL_PACKAGE = Object.freeze({
  packageId: 'aelion.studio.builtin',
  packageVersion: '1.0.0',
  packageIntegrity: STUDIO_INTEGRITY,
});

export interface VideoTransitionPresetMeta {
  readonly preset: VideoTransitionPreset;
  readonly materialId: string;
  readonly defaultDurationUs: number;
  readonly definition: IrMaterialDefinition;
}

/** Transitions that have played through the migration programs since the first studio release. */
const MIGRATION_TRANSITIONS: Readonly<Partial<Record<VideoTransitionPreset, string>>> = {
  'cross-dissolve': 'diffusion-dissolve',
  'fade-black': 'diffusion-fade-to-black',
  'fade-white': 'diffusion-fade-to-white',
};

/**
 * Older slides keep their program and read back as the way they move: the incoming picture of
 * slide-from-right travels left. Direction names follow the motion, like the catalog labels (向左滑入 …).
 */
const MIGRATION_TRANSITION_ALIASES: Readonly<Record<string, VideoTransitionPreset>> = {
  'diffusion-slide-from-right': 'slide-left',
  'diffusion-slide-from-left': 'slide-right',
};

function transitionDefinition(preset: VideoTransitionPreset): IrMaterialDefinition {
  const migration = MIGRATION_TRANSITIONS[preset];
  return migration
    ? { ...migrationMaterialPackage, materialId: migration }
    : { ...STUDIO_MATERIAL_PACKAGE, materialId: studioTransitionMaterialId(preset) };
}

export const VIDEO_TRANSITION_PRESETS = Object.fromEntries(
  VIDEO_TRANSITIONS.map((spec) => {
    const definition = transitionDefinition(spec.id);
    const meta: VideoTransitionPresetMeta = {
      preset: spec.id,
      materialId: definition.materialId,
      defaultDurationUs: spec.defaultDurationUs,
      definition,
    };
    return [spec.id, meta];
  }),
) as Readonly<Record<VideoTransitionPreset, VideoTransitionPresetMeta>>;

const GRAPH_SCHEMA = 'https://aelion.dev/schemas/material-graph-1.0.0.json';
const VISUAL_NODE_SET = 'aelion.visual/1.0.0';

const WARM_FILM_GRAPH: MaterialGraph = {
  $schema: GRAPH_SCHEMA,
  graphVersion: '1.0.0',
  nodeSet: VISUAL_NODE_SET,
  nodes: [
    {
      id: 'temp',
      type: 'color.temperature',
      typeVersion: '1.0.0',
      inputs: {
        source: { inputPort: 'source' },
        amount: { parameter: 'warmth' },
      },
    },
    {
      id: 'lift',
      type: 'color.lift-black',
      typeVersion: '1.0.0',
      inputs: {
        source: { node: 'temp', output: 'frame' },
        amount: { parameter: 'lift' },
      },
    },
    {
      id: 'contrast',
      type: 'color.contrast',
      typeVersion: '1.0.0',
      inputs: {
        source: { node: 'lift', output: 'frame' },
        amount: { parameter: 'contrast' },
      },
    },
  ],
  outputs: {
    result: { node: 'contrast', output: 'frame' },
  },
};

const SOFT_GLOW_GRAPH: MaterialGraph = {
  $schema: GRAPH_SCHEMA,
  graphVersion: '1.0.0',
  nodeSet: VISUAL_NODE_SET,
  nodes: [
    {
      id: 'highlights',
      type: 'color.extract-highlights',
      typeVersion: '1.0.0',
      inputs: {
        source: { inputPort: 'source' },
        threshold: { parameter: 'threshold' },
      },
    },
    {
      id: 'blur',
      type: 'blur.gaussian',
      typeVersion: '1.0.0',
      inputs: {
        source: { node: 'highlights', output: 'frame' },
        radiusPx: { parameter: 'radiusPx' },
      },
    },
    {
      id: 'scale',
      type: 'color.scale-rgb',
      typeVersion: '1.0.0',
      inputs: {
        source: { node: 'blur', output: 'frame' },
        scale: { parameter: 'intensity' },
      },
    },
    {
      id: 'screen',
      type: 'composite.screen',
      typeVersion: '1.0.0',
      inputs: {
        base: { inputPort: 'source' },
        overlay: { node: 'scale', output: 'frame' },
      },
    },
  ],
  outputs: {
    result: { node: 'screen', output: 'frame' },
  },
};

const CINEMATIC_GRAPH: MaterialGraph = {
  $schema: GRAPH_SCHEMA,
  graphVersion: '1.0.0',
  nodeSet: VISUAL_NODE_SET,
  nodes: [
    {
      id: 'temp',
      type: 'color.temperature',
      typeVersion: '1.0.0',
      inputs: {
        source: { inputPort: 'source' },
        amount: { parameter: 'temperature' },
      },
    },
    {
      id: 'contrast',
      type: 'color.contrast',
      typeVersion: '1.0.0',
      inputs: {
        source: { node: 'temp', output: 'frame' },
        amount: { parameter: 'contrast' },
      },
    },
    {
      id: 'sat',
      type: 'color.saturation',
      typeVersion: '1.0.0',
      inputs: {
        source: { node: 'contrast', output: 'frame' },
        amount: { parameter: 'saturation' },
      },
    },
    {
      id: 'lift',
      type: 'color.lift-black',
      typeVersion: '1.0.0',
      inputs: {
        source: { node: 'sat', output: 'frame' },
        amount: { parameter: 'lift' },
      },
    },
  ],
  outputs: {
    result: { node: 'lift', output: 'frame' },
  },
};

let compiledStudioProgramsCache: Readonly<
  Record<'warm-film' | 'soft-glow' | 'cinematic', WebGl2MaterialProgram>
> | null = null;

export function compiledStudioPrograms(): Readonly<
  Record<'warm-film' | 'soft-glow' | 'cinematic', WebGl2MaterialProgram>
> {
  if (compiledStudioProgramsCache !== null) return compiledStudioProgramsCache;
  compiledStudioProgramsCache = Object.freeze({
    'warm-film': compileMaterialGraphToWebGl2(WARM_FILM_GRAPH, {
      inputPorts: { source: 'visual-frame' },
      parameters: { warmth: 'float', lift: 'float', contrast: 'float' },
    }),
    'soft-glow': compileMaterialGraphToWebGl2(SOFT_GLOW_GRAPH, {
      inputPorts: { source: 'visual-frame' },
      parameters: { threshold: 'float', radiusPx: 'float', intensity: 'float' },
    }),
    cinematic: compileMaterialGraphToWebGl2(CINEMATIC_GRAPH, {
      inputPorts: { source: 'visual-frame' },
      parameters: { temperature: 'float', contrast: 'float', saturation: 'float', lift: 'float' },
    }),
  });
  return compiledStudioProgramsCache;
}

export interface VideoEffectPresetMeta {
  readonly preset: VideoEffectPreset;
  readonly definition: IrMaterialDefinition;
  readonly defaultIntensity: number;
  readonly defaultParams: Readonly<Record<string, number>>;
}

type Params = Record<string, number>;

/**
 * How an effect reads `intensity`. The first studio effects keep their original mapping; the newer ones scale
 * their natural strength parameter so that intensity 1 is the catalog default. Effects without one ignore it.
 */
interface IntensityMapping {
  readonly defaultIntensity: number;
  readonly toParams: (intensity: number) => Params;
  readonly fromParams: (params: Params) => number;
}

const round = (value: number, digits = 4) => Number(value.toFixed(digits));
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function scaled(param: string, scale: number, maxIntensity = Infinity): IntensityMapping {
  return {
    defaultIntensity: 1,
    toParams: (intensity) => ({ [param]: round(clamp(intensity, 0, maxIntensity) * scale) }),
    fromParams: (params) => (params[param] ?? scale) / scale,
  };
}

const percentOf = (defaultIntensity: number, maxIntensity: number): IntensityMapping => ({
  defaultIntensity,
  toParams: (intensity) => ({ value: round(clamp(intensity, 0, maxIntensity) * 100, 2) }),
  fromParams: (params) => (params.value ?? 100) / 100,
});

const INTENSITY: Readonly<Partial<Record<VideoEffectPreset, IntensityMapping>>> = {
  'warm-film': {
    defaultIntensity: 1,
    toParams: (intensity) => {
      const k = clamp(intensity, 0, 2);
      return { warmth: round(0.16 * k), lift: round(0.04 * k), contrast: round(1 + 0.08 * k) };
    },
    fromParams: (params) => (params.warmth ?? 0.16) / 0.16,
  },
  'soft-glow': {
    defaultIntensity: 0.65,
    toParams: (intensity) => {
      const k = clamp(intensity, 0, 2);
      return { radiusPx: Math.max(1, round(14 * Math.max(0.25, k), 2)), intensity: round(0.65 * k) };
    },
    fromParams: (params) => (params.intensity ?? 0.45) / 0.65,
  },
  cinematic: {
    defaultIntensity: 1,
    toParams: (intensity) => {
      const k = clamp(intensity, 0, 2);
      return {
        temperature: round(-0.08 * k),
        contrast: round(1 + 0.18 * k),
        saturation: round(clamp(1 - 0.12 * k, 0, 2)),
        lift: round(0.03 * k),
      };
    },
    fromParams: (params) => ((params.contrast ?? 1.18) - 1) / 0.18,
  },
  grayscale: percentOf(1, 1),
  sepia: percentOf(1, 1),
  invert: percentOf(1, 1),
  brightness: percentOf(1.15, 4),
  contrast: percentOf(1.2, 4),
  saturate: percentOf(1.3, 4),
  blur: {
    defaultIntensity: 0.5,
    toParams: (intensity) => ({ value: round(clamp(intensity, 0, 4) * 16, 2) }),
    fromParams: (params) => (params.value ?? 8) / 16,
  },
  'hue-rotate': {
    defaultIntensity: 0.5,
    toParams: (intensity) => ({ value: round(intensity * 60, 2) }),
    fromParams: (params) => (params.value ?? 30) / 60,
  },
  'teal-orange': scaled('intensity', 1),
  'bleach-bypass': scaled('intensity', 1),
  vintage: scaled('intensity', 1),
  cool: scaled('intensity', 1),
  noir: scaled('intensity', 1),
  faded: scaled('intensity', 1),
  'directional-blur': scaled('amount', 20),
  'zoom-blur': scaled('amount', 30),
  sharpen: scaled('amount', 50),
  vignette: scaled('amount', 50),
  grain: scaled('amount', 25),
  pixelate: scaled('size', 16),
  'rgb-split': scaled('amount', 6),
};

/** Effects whose material predates the catalog; old projects store these ids. */
const LEGACY_EFFECT_DEFINITIONS: Readonly<Partial<Record<VideoEffectPreset, IrMaterialDefinition>>> = {
  'warm-film': { ...STUDIO_MATERIAL_PACKAGE, materialId: 'studio-warm-film' },
  'soft-glow': { ...STUDIO_MATERIAL_PACKAGE, materialId: 'studio-soft-glow' },
  cinematic: { ...STUDIO_MATERIAL_PACKAGE, materialId: 'studio-cinematic' },
  grayscale: { ...migrationMaterialPackage, materialId: 'diffusion-grayscale' },
  sepia: { ...migrationMaterialPackage, materialId: 'diffusion-sepia' },
  invert: { ...migrationMaterialPackage, materialId: 'diffusion-invert' },
  blur: { ...migrationMaterialPackage, materialId: 'diffusion-blur' },
  brightness: { ...migrationMaterialPackage, materialId: 'diffusion-brightness' },
  contrast: { ...migrationMaterialPackage, materialId: 'diffusion-contrast' },
  saturate: { ...migrationMaterialPackage, materialId: 'diffusion-saturate' },
  'hue-rotate': { ...migrationMaterialPackage, materialId: 'diffusion-hue-rotate' },
};

function effectDefinition(preset: VideoEffectPreset): IrMaterialDefinition {
  return (
    LEGACY_EFFECT_DEFINITIONS[preset] ?? { ...STUDIO_MATERIAL_PACKAGE, materialId: studioEffectMaterialId(preset) }
  );
}

export const VIDEO_EFFECT_PRESETS = Object.fromEntries(
  VIDEO_EFFECTS.map((spec) => {
    const meta: VideoEffectPresetMeta = {
      preset: spec.id,
      definition: effectDefinition(spec.id),
      defaultIntensity: INTENSITY[spec.id]?.defaultIntensity ?? 1,
      defaultParams: videoEffectParams(spec.id),
    };
    return [spec.id, meta];
  }),
) as Readonly<Record<VideoEffectPreset, VideoEffectPresetMeta>>;

export function registerBuiltinVideoMaterials(registry: MigrationMaterialRegistry): () => void {
  const disposers: Array<() => void> = [];
  const overrides = migrationOverridePrograms();
  disposers.push(
    installMigrationMaterials({
      register: (definition, program) => registry.register(definition, overrides[definition.materialId] ?? program),
    }),
  );
  const compiled = compiledStudioPrograms();
  for (const preset of ['warm-film', 'soft-glow', 'cinematic'] as const) {
    disposers.push(registry.register(VIDEO_EFFECT_PRESETS[preset].definition, compiled[preset]));
  }
  for (const [preset, program] of Object.entries(studioEffectPrograms())) {
    disposers.push(registry.register(VIDEO_EFFECT_PRESETS[preset as VideoEffectPreset].definition, program));
  }
  for (const [preset, program] of Object.entries(studioTransitionPrograms())) {
    disposers.push(registry.register(VIDEO_TRANSITION_PRESETS[preset as VideoTransitionPreset].definition, program));
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}

export function transitionDefinitionForPreset(preset: VideoTransitionPreset): IrMaterialDefinition {
  return { ...VIDEO_TRANSITION_PRESETS[preset].definition };
}

function sameMaterial(definition: Partial<IrMaterialDefinition>, known: IrMaterialDefinition): boolean {
  return (
    definition.materialId === known.materialId && (!definition.packageId || definition.packageId === known.packageId)
  );
}

export function presetForTransitionDefinition(
  definition: Partial<IrMaterialDefinition> | undefined,
): VideoTransitionPreset | undefined {
  if (!definition?.materialId) return undefined;
  for (const meta of Object.values(VIDEO_TRANSITION_PRESETS)) {
    if (sameMaterial(definition, meta.definition)) return meta.preset;
  }
  const alias = MIGRATION_TRANSITION_ALIASES[definition.materialId];
  return alias && (!definition.packageId || definition.packageId === migrationMaterialPackage.packageId)
    ? alias
    : undefined;
}

export function presetForEffectDefinition(
  definition: Partial<IrMaterialDefinition> | undefined,
): VideoEffectPreset | undefined {
  if (!definition?.materialId) return undefined;
  for (const meta of Object.values(VIDEO_EFFECT_PRESETS)) {
    if (sameMaterial(definition, meta.definition)) return meta.preset;
  }
  return undefined;
}

/**
 * Every parameter of an effect: catalog defaults, then what `intensity` maps to, then explicit `params`, each
 * clamped to the catalog range (switches to 0/1). Hidden size parameters default to the canvas.
 */
export function effectMaterialSpec(
  preset: VideoEffectPreset,
  options: {
    intensity?: number;
    params?: Record<string, number>;
    width?: number;
    height?: number;
  } = {},
): { definition: IrMaterialDefinition; parameters: JsonObject } {
  const meta = VIDEO_EFFECT_PRESETS[preset];
  const canvas: Params = { width: options.width ?? 1920, height: options.height ?? 1080 };
  const mapping = INTENSITY[preset];
  const fromIntensity =
    mapping && typeof options.intensity === 'number' && Number.isFinite(options.intensity)
      ? mapping.toParams(options.intensity)
      : {};
  const parameters: JsonObject = {};
  for (const param of videoEffectSpec(preset)?.params ?? []) {
    const given = options.params?.[param.id];
    const value =
      typeof given === 'number' && Number.isFinite(given)
        ? given
        : (fromIntensity[param.id] ?? (param.hidden ? canvas[param.id] : undefined) ?? param.default);
    const clamped = clamp(value, param.min, param.max);
    parameters[param.id] = param.toggle ? (clamped >= 0.5 ? 1 : 0) : clamped;
  }
  return { definition: { ...meta.definition }, parameters };
}

export function effectIntensityFromParameters(preset: VideoEffectPreset, parameters: JsonObject): number {
  const mapping = INTENSITY[preset];
  if (!mapping) return 1;
  const numbers: Params = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (typeof value === 'number' && Number.isFinite(value)) numbers[key] = value;
  }
  return Number(mapping.fromParams(numbers).toFixed(3));
}
