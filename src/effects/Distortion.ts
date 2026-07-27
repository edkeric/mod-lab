/**
 * Waveshaping saturation.
 *
 * A `WaveShaperNode` maps each input sample through a curve. A straight line is a
 * no-op; bending it towards the horizontal compresses peaks and generates
 * harmonics that were not in the original signal — which is what "warmth", "drive"
 * and "distortion" all are, differing only in degree.
 *
 * Two details do most of the work:
 *
 * - **A smooth curve, not a hard clip.** Hard clipping has a corner in it, and a
 *   corner generates harmonics far above the audible range. Those fold back down as
 *   aliasing, heard as a metallic fizz unrelated to the note. A `tanh`-shaped curve
 *   has no corner.
 * - **4× oversampling.** The node runs the shaper at four times the sample rate and
 *   filters before decimating, which suppresses whatever aliasing remains. It is a
 *   one-line setting and the single biggest quality difference in the effect.
 *
 * The post-shaper low-pass tames the top of the harmonic series that saturation
 * adds, and the output trim compensates for the level rise that comes with drive —
 * without it, turning the knob up only sounds "better" because it is louder.
 */

import {
  AbstractEffect,
  createSaturationCurve,
  dbToGain,
  defineParameter,
  setParamSmooth,
  type EffectDefinition,
  type ModuleContext,
  type ModuleOptions,
} from '@/engine';

export const DISTORTION_PARAMETERS = [
  defineParameter({ id: 'drive', name: 'Drive', min: 0, max: 1, defaultValue: 0.35 }),
  defineParameter({
    id: 'tone',
    name: 'Tone',
    min: 500,
    max: 16000,
    defaultValue: 5000,
    unit: 'Hz',
    curve: 'exponential',
  }),
  defineParameter({
    id: 'trim',
    name: 'Output',
    min: -24,
    max: 6,
    defaultValue: -6,
    unit: 'dB',
  }),
  defineParameter({ id: 'mix', name: 'Mix', min: 0, max: 1, defaultValue: 1 }),
] as const;

class Distortion extends AbstractEffect {
  readonly #shaper: WaveShaperNode;
  readonly #tone: BiquadFilterNode;
  readonly #trim: GainNode;

  constructor(moduleContext: ModuleContext, options: ModuleOptions) {
    super('distortion', moduleContext, options, DISTORTION_PARAMETERS);

    const { context } = moduleContext;
    this.#shaper = context.createWaveShaper();
    this.#tone = context.createBiquadFilter();
    this.#trim = context.createGain();

    this.#tone.type = 'lowpass';
    // See the class note: this one assignment removes most of the aliasing.
    this.#shaper.oversample = '4x';

    this.input.connect(this.#shaper);
    this.#shaper.connect(this.#tone);
    this.#tone.connect(this.#trim);
    this.#trim.connect(this.wet);

    this.applyInitialValues();
  }

  protected override onParameterChange(id: string, value: number): void {
    const when = this.now();
    switch (id) {
      case 'drive':
        // The curve is a table, not an AudioParam, so it cannot be ramped. Swapping
        // it is click-free regardless: the mapping changes but the signal passing
        // through it stays continuous.
        this.#shaper.curve = createSaturationCurve(value);
        break;
      case 'tone':
        setParamSmooth(this.#tone.frequency, value, when);
        break;
      case 'trim':
        setParamSmooth(this.#trim.gain, dbToGain(value), when);
        break;
      case 'mix':
        this.setMix(value, when);
        break;
      default:
        break;
    }
  }

  protected override disconnectNodes(): void {
    this.#shaper.disconnect();
    this.#tone.disconnect();
    this.#trim.disconnect();
  }
}

/** Registry entry for the saturation effect. */
export const distortionDefinition: EffectDefinition = {
  id: 'distortion',
  name: 'Distortion',
  parameters: DISTORTION_PARAMETERS,
  create: (context, options) => new Distortion(context, options),
};
