/**
 * A switchable biquad filter as an insert effect.
 *
 * Distinct from the filter inside {@link polySynthDefinition}: that one is
 * per-voice and envelope-driven, this one processes a whole track after its
 * effects. Sweeping a bus filter is a mix gesture; sweeping a voice filter is part
 * of the sound.
 *
 * The filter *type* is an enumerated parameter rather than a separate class per
 * type. All five share one node and one set of controls, so splitting them would
 * mean five near-identical modules and five registry entries for what the user
 * experiences as one control.
 */

import {
  AbstractEffect,
  defineParameter,
  setParamSmooth,
  type EffectDefinition,
  type ModuleContext,
  type ModuleOptions,
} from '@/engine';

/** Filter responses offered, in the order the `type` parameter indexes them. */
export const FILTER_TYPES = ['lowpass', 'highpass', 'bandpass', 'notch', 'peaking'] as const;

export type FilterType = (typeof FILTER_TYPES)[number];

export const FILTER_PARAMETERS = [
  defineParameter({
    id: 'type',
    name: 'Type',
    min: 0,
    max: FILTER_TYPES.length - 1,
    defaultValue: 0,
    step: 1,
    choices: FILTER_TYPES,
  }),
  defineParameter({
    id: 'cutoff',
    name: 'Cutoff',
    min: 20,
    max: 18000,
    defaultValue: 8000,
    unit: 'Hz',
    curve: 'exponential',
  }),
  defineParameter({ id: 'resonance', name: 'Resonance', min: 0.1, max: 24, defaultValue: 1 }),
  defineParameter({
    id: 'gain',
    name: 'Peak Gain',
    min: -24,
    max: 24,
    defaultValue: 0,
    unit: 'dB',
  }),
  defineParameter({ id: 'mix', name: 'Mix', min: 0, max: 1, defaultValue: 1 }),
] as const;

class Filter extends AbstractEffect {
  readonly #filter: BiquadFilterNode;

  constructor(moduleContext: ModuleContext, options: ModuleOptions) {
    super('filter', moduleContext, options, FILTER_PARAMETERS);

    this.#filter = moduleContext.context.createBiquadFilter();
    this.input.connect(this.#filter);
    this.#filter.connect(this.wet);

    this.applyInitialValues();
  }

  protected override onParameterChange(id: string, value: number): void {
    const when = this.now();
    switch (id) {
      case 'type':
        // Rounded because an enumerated parameter is still stored as a number.
        this.#filter.type = FILTER_TYPES[Math.round(value)] ?? 'lowpass';
        break;
      case 'cutoff':
        setParamSmooth(this.#filter.frequency, value, when);
        break;
      case 'resonance':
        setParamSmooth(this.#filter.Q, value, when);
        break;
      case 'gain':
        // Only meaningful for `peaking`; the node ignores it for the others, so no
        // conditional is needed here.
        setParamSmooth(this.#filter.gain, value, when);
        break;
      case 'mix':
        this.setMix(value, when);
        break;
      default:
        break;
    }
  }

  protected override disconnectNodes(): void {
    this.#filter.disconnect();
  }
}

/** Registry entry for the insert filter. */
export const filterDefinition: EffectDefinition = {
  id: 'filter',
  name: 'Filter',
  parameters: FILTER_PARAMETERS,
  create: (context, options) => new Filter(context, options),
};
