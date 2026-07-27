/**
 * Built-in effects.
 *
 * Same shape as `@/modules`: definitions are registered by an explicit call, and no
 * other layer holds a list of what exists. Adding an effect is a new file plus one
 * line here.
 */

import { effectRegistry, type EffectDefinition } from '@/engine';

import { delayDefinition } from './Delay';
import { distortionDefinition } from './Distortion';
import { filterDefinition } from './Filter';
import { reverbDefinition } from './Reverb';

export * from './Delay';
export * from './Reverb';
export * from './Distortion';
export * from './Filter';

/** Every effect shipped with ModuLab. */
export const BUILT_IN_EFFECTS: readonly EffectDefinition[] = [
  filterDefinition,
  distortionDefinition,
  delayDefinition,
  reverbDefinition,
];

/** Registers the built-in effects. Idempotent. */
export function registerBuiltInEffects(): void {
  effectRegistry.registerAll(BUILT_IN_EFFECTS, { replace: true });
}
