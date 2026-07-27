/**
 * Built-in instruments.
 *
 * Importing this module registers them. Registration is an explicit call rather
 * than a side effect of importing each synth, so a host that wants a different set
 * — fewer modules for a smaller bundle, or its own alongside these — can choose.
 *
 * Note what is *not* here: no `switch` on instrument type, and no list any other
 * layer has to be told about. Adding a synth means writing the module and adding
 * one line below; the UI, the loader and the save format pick it up from the
 * registry.
 */

import { instrumentRegistry, type InstrumentDefinition } from '@/engine';

import { drumKitDefinition } from './DrumKit';
import { fmSynthDefinition } from './FmSynth';
import { polySynthDefinition } from './PolySynth';

export * from './PolySynth';
export * from './FmSynth';
export * from './DrumKit';

/** Every instrument shipped with ModuLab. */
export const BUILT_IN_INSTRUMENTS: readonly InstrumentDefinition[] = [
  polySynthDefinition,
  fmSynthDefinition,
  drumKitDefinition,
];

/**
 * Registers the built-in instruments.
 *
 * Idempotent, so a host may call it defensively: re-registering replaces the
 * existing entry with the identical definition rather than throwing.
 */
export function registerBuiltInInstruments(): void {
  instrumentRegistry.registerAll(BUILT_IN_INSTRUMENTS, { replace: true });
}
