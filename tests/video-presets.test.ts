import test from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from '@aelionsdk/core';
import type { WebGl2MaterialProgram } from '@aelionsdk/material-compiler';
import { migrationMaterialPackage, RuntimeMaterialRegistry } from '@aelionsdk/sdk';
import {
  effectIntensityFromParameters,
  effectMaterialSpec,
  presetForEffectDefinition,
  presetForTransitionDefinition,
  registerBuiltinVideoMaterials,
  transitionDefinitionForPreset,
  VIDEO_EFFECT_PRESETS,
  VIDEO_TRANSITION_PRESETS,
} from '../electron/core/video/video-presets';
import { VIDEO_EFFECTS, VIDEO_TRANSITIONS } from '../shared/video/video-effects-catalog';

function withRegistry(run: (registry: RuntimeMaterialRegistry) => void) {
  const registry = new RuntimeMaterialRegistry();
  const dispose = registerBuiltinVideoMaterials(registry);
  try {
    run(registry);
  } finally {
    dispose();
  }
}

function boundParameters(program: WebGl2MaterialProgram): Set<string> {
  const uniforms = [...program.uniforms, ...(program.passes ?? []).flatMap((pass) => pass.uniforms)];
  return new Set(uniforms.flatMap((uniform) => (uniform.source.kind === 'parameter' ? [uniform.source.id] : [])));
}

function assertPassesWellFormed(name: string, program: WebGl2MaterialProgram) {
  const seen = new Set<string>();
  for (const pass of program.passes ?? []) {
    assert.ok(!seen.has(pass.id), `${name}: pass ${pass.id} is unique`);
    for (const input of pass.inputs) {
      if (input.source.kind === 'external') {
        assert.ok(program.inputPorts.includes(input.source.port), `${name}: ${pass.id} reads a declared port`);
      } else {
        assert.ok(seen.has(input.source.passId), `${name}: ${pass.id} reads an earlier pass`);
      }
    }
    seen.add(pass.id);
  }
  const plan = program.executionPlan.passes.length;
  assert.equal(plan, Math.max(1, program.passes?.length ?? 0), `${name}: execution plan lists every pass`);
}

test('every catalog effect has a registered program whose uniforms are exactly its catalog parameters', () => {
  withRegistry((registry) => {
    assert.deepEqual(Object.keys(VIDEO_EFFECT_PRESETS).sort(), VIDEO_EFFECTS.map((effect) => effect.id).sort());
    for (const spec of VIDEO_EFFECTS) {
      const material = effectMaterialSpec(spec.id, { width: 1280, height: 720 });
      const program = registry.resolveProgram(
        material.definition,
        material.parameters as Readonly<Record<string, JsonValue>>,
      );
      assert.ok(program, `${spec.id} resolves a program`);
      assert.equal(program.backend, 'webgl2');
      assert.deepEqual(program.inputPorts, ['source'], `${spec.id} reads one picture`);
      assert.deepEqual(
        [...boundParameters(program)].sort(),
        spec.params.map((param) => param.id).sort(),
        `${spec.id} binds u_parameter_<id> for each catalog parameter`,
      );
      for (const uniform of [...program.uniforms, ...(program.passes ?? []).flatMap((pass) => pass.uniforms)]) {
        if (uniform.source.kind === 'parameter') assert.equal(uniform.name, `u_parameter_${uniform.source.id}`);
      }
      assertPassesWellFormed(spec.id, program);
    }
  });
});

test('every catalog transition has a registered program driven by transition progress', () => {
  withRegistry((registry) => {
    assert.deepEqual(
      Object.keys(VIDEO_TRANSITION_PRESETS).sort(),
      VIDEO_TRANSITIONS.map((transition) => transition.id).sort(),
    );
    const materials = new Set<string>();
    for (const spec of VIDEO_TRANSITIONS) {
      const meta = VIDEO_TRANSITION_PRESETS[spec.id];
      assert.equal(meta.defaultDurationUs, spec.defaultDurationUs);
      assert.equal(meta.materialId, meta.definition.materialId);
      materials.add(meta.materialId);
      const program = registry.resolveProgram(transitionDefinitionForPreset(spec.id), {});
      assert.ok(program, `${spec.id} resolves a program`);
      assert.deepEqual(program.inputPorts, ['from', 'to']);
      assert.equal(boundParameters(program).size, 0, `${spec.id} needs no parameters`);
      const systems = [...program.uniforms, ...(program.passes ?? []).flatMap((pass) => pass.uniforms)].flatMap(
        (uniform) => (uniform.source.kind === 'system' ? [uniform.source.id] : []),
      );
      assert.ok(systems.includes('transitionProgress'), `${spec.id} reads progress`);
      assertPassesWellFormed(spec.id, program);
    }
    assert.equal(materials.size, VIDEO_TRANSITIONS.length, 'each transition has its own material');
  });
});

test('disposing the registration removes every program', () => {
  const registry = new RuntimeMaterialRegistry();
  const dispose = registerBuiltinVideoMaterials(registry);
  dispose();
  for (const meta of Object.values(VIDEO_TRANSITION_PRESETS)) {
    assert.equal(registry.resolveProgram(meta.definition, {}), undefined);
  }
  for (const meta of Object.values(VIDEO_EFFECT_PRESETS)) {
    assert.equal(registry.resolveProgram(meta.definition, {}), undefined);
  }
  // Registering again into the same registry works once the first registration is gone.
  registerBuiltinVideoMaterials(registry)();
});

test('effectMaterialSpec returns every catalog parameter, clamped, with switches as 0/1 and the canvas size', () => {
  const cases: Array<{ intensity?: number; extreme?: 'low' | 'high' | 'nan' }> = [
    {},
    { intensity: 0 },
    { intensity: 0.5 },
    { intensity: 1 },
    { intensity: 3 },
    { intensity: -2 },
    { extreme: 'low' },
    { extreme: 'high' },
    { extreme: 'nan' },
  ];
  for (const spec of VIDEO_EFFECTS) {
    for (const { intensity, extreme } of cases) {
      const params = extreme
        ? Object.fromEntries(
            spec.params.map((param) => [
              param.id,
              extreme === 'nan' ? Number.NaN : extreme === 'low' ? param.min - 1000 : param.max + 1000,
            ]),
          )
        : undefined;
      const { parameters } = effectMaterialSpec(spec.id, { intensity, params, width: 1280, height: 720 });
      assert.deepEqual(Object.keys(parameters).sort(), spec.params.map((param) => param.id).sort(), spec.id);
      for (const param of spec.params) {
        const value = parameters[param.id];
        assert.equal(typeof value, 'number', `${spec.id}.${param.id}`);
        assert.ok(Number.isFinite(value), `${spec.id}.${param.id} is finite`);
        const number = value as number;
        assert.ok(number >= param.min && number <= param.max, `${spec.id}.${param.id}=${number} within range`);
        if (param.toggle) assert.ok(number === 0 || number === 1, `${spec.id}.${param.id} is a switch`);
        if (extreme === 'low') assert.equal(number, param.min);
        if (extreme === 'high') assert.equal(number, param.max);
        if (param.hidden && !extreme) assert.equal(number, param.id === 'width' ? 1280 : 720);
      }
    }
    // Without intensity or values, an effect gets the catalog defaults.
    const defaults = effectMaterialSpec(spec.id).parameters;
    for (const param of spec.params) assert.equal(defaults[param.id], param.default, `${spec.id}.${param.id} default`);
    assert.deepEqual(VIDEO_EFFECT_PRESETS[spec.id].defaultParams, defaults);
  }
});

test('explicit parameters win over intensity, which drives the natural strength parameter', () => {
  assert.equal(effectMaterialSpec('vignette', { intensity: 2 }).parameters.amount, 100);
  assert.equal(effectMaterialSpec('vignette', { intensity: 2, params: { amount: 10 } }).parameters.amount, 10);
  assert.equal(effectMaterialSpec('teal-orange', { intensity: 0.4 }).parameters.intensity, 0.4);
  assert.equal(effectMaterialSpec('pixelate', { intensity: 2 }).parameters.size, 32);
  assert.equal(effectMaterialSpec('invert', { intensity: 0.25 }).parameters.value, 25);
  assert.equal(effectMaterialSpec('flip', { params: { horizontal: 0.2, vertical: 0.7 } }).parameters.horizontal, 0);
  assert.equal(effectMaterialSpec('flip', { params: { horizontal: 0.2, vertical: 0.7 } }).parameters.vertical, 1);
  // Effects without a single strength ignore intensity.
  assert.deepEqual(
    effectMaterialSpec('color-adjust', { intensity: 0.3 }).parameters,
    effectMaterialSpec('color-adjust').parameters,
  );
  assert.deepEqual(effectMaterialSpec('chroma-key', { params: { keyG: 177, spill: 20, bogus: 3 } }).parameters, {
    keyR: 0,
    keyG: 177,
    keyB: 0,
    similarity: 40,
    smoothness: 10,
    spill: 20,
  });

  for (const [preset, intensity] of [
    ['vignette', 0.6],
    ['grain', 2],
    ['directional-blur', 1.5],
    ['zoom-blur', 0.5],
    ['sharpen', 3],
    ['rgb-split', 2],
    ['noir', 0.35],
  ] as const) {
    const { parameters } = effectMaterialSpec(preset, { intensity });
    assert.equal(effectIntensityFromParameters(preset, parameters), intensity, preset);
  }
  assert.equal(effectIntensityFromParameters('color-balance', effectMaterialSpec('color-balance').parameters), 1);
});

test('presets and their material definitions map both ways', () => {
  for (const spec of VIDEO_EFFECTS) {
    const { definition } = effectMaterialSpec(spec.id);
    assert.equal(presetForEffectDefinition(definition), spec.id);
    assert.equal(presetForEffectDefinition({ materialId: definition.materialId }), spec.id);
    assert.equal(presetForEffectDefinition({ ...definition, packageId: 'someone.else' }), undefined);
  }
  for (const spec of VIDEO_TRANSITIONS) {
    const definition = transitionDefinitionForPreset(spec.id);
    assert.equal(presetForTransitionDefinition(definition), spec.id);
    assert.equal(presetForTransitionDefinition({ materialId: definition.materialId }), spec.id);
    assert.equal(presetForTransitionDefinition({ ...definition, packageId: 'someone.else' }), undefined);
  }
  assert.equal(presetForEffectDefinition(undefined), undefined);
  assert.equal(presetForEffectDefinition({ materialId: 'nope' }), undefined);
  assert.equal(presetForTransitionDefinition({ materialId: 'nope' }), undefined);
  // Older slides read back as the direction they move.
  assert.equal(
    presetForTransitionDefinition({ ...migrationMaterialPackage, materialId: 'diffusion-slide-from-right' }),
    'slide-left',
  );
  assert.equal(presetForTransitionDefinition({ materialId: 'diffusion-slide-from-left' }), 'slide-right');
});

test('presets from before the catalog keep their materials and intensity mapping', () => {
  const effectIds: Record<string, string> = {
    'warm-film': 'aelion.studio.builtin/studio-warm-film',
    'soft-glow': 'aelion.studio.builtin/studio-soft-glow',
    cinematic: 'aelion.studio.builtin/studio-cinematic',
    grayscale: 'aelion.migration.builtin/diffusion-grayscale',
    sepia: 'aelion.migration.builtin/diffusion-sepia',
    blur: 'aelion.migration.builtin/diffusion-blur',
    brightness: 'aelion.migration.builtin/diffusion-brightness',
    contrast: 'aelion.migration.builtin/diffusion-contrast',
    saturate: 'aelion.migration.builtin/diffusion-saturate',
    'hue-rotate': 'aelion.migration.builtin/diffusion-hue-rotate',
  };
  for (const [preset, id] of Object.entries(effectIds)) {
    const { definition } = VIDEO_EFFECT_PRESETS[preset as keyof typeof VIDEO_EFFECT_PRESETS];
    assert.equal(`${definition.packageId}/${definition.materialId}`, id, preset);
  }
  const transitionIds: Record<string, string> = {
    'cross-dissolve': 'diffusion-dissolve',
    'fade-black': 'diffusion-fade-to-black',
    'fade-white': 'diffusion-fade-to-white',
  };
  for (const [preset, materialId] of Object.entries(transitionIds)) {
    const meta = VIDEO_TRANSITION_PRESETS[preset as keyof typeof VIDEO_TRANSITION_PRESETS];
    assert.equal(meta.materialId, materialId);
    assert.equal(meta.definition.packageId, migrationMaterialPackage.packageId);
  }

  const spec = (preset: Parameters<typeof effectMaterialSpec>[0], intensity: number) =>
    effectMaterialSpec(preset, { intensity, width: 1280, height: 720 }).parameters;
  assert.deepEqual(spec('warm-film', 0.9), { warmth: 0.144, lift: 0.036, contrast: 1.072 });
  assert.deepEqual(spec('soft-glow', 0.5), { threshold: 0.65, radiusPx: 7, intensity: 0.325 });
  assert.deepEqual(spec('cinematic', 1), { temperature: -0.08, contrast: 1.18, saturation: 0.88, lift: 0.03 });
  assert.deepEqual(spec('grayscale', 0.4), { value: 40 });
  assert.deepEqual(spec('blur', 0.5), { value: 8, width: 1280, height: 720 });
  assert.deepEqual(spec('brightness', 1.2), { value: 120 });
  assert.deepEqual(spec('saturate', 4), { value: 300 });
  assert.deepEqual(spec('hue-rotate', 1), { value: 60 });
  assert.equal(effectIntensityFromParameters('warm-film', spec('warm-film', 0.9)), 0.9);
  assert.equal(effectIntensityFromParameters('soft-glow', spec('soft-glow', 0.5)), 0.5);
  assert.equal(effectIntensityFromParameters('cinematic', spec('cinematic', 1.5)), 1.5);
  assert.equal(effectIntensityFromParameters('blur', spec('blur', 2)), 2);
  assert.equal(effectIntensityFromParameters('hue-rotate', spec('hue-rotate', 0.5)), 0.5);
  assert.equal(effectIntensityFromParameters('contrast', { value: 80 }), 0.8);
});
