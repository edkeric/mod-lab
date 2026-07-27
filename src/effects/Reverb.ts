/**
 * A convolution reverb with a synthesised impulse response.
 *
 * Rather than shipping impulse-response audio files, the tail is generated from
 * seeded noise shaped by an exponential decay. That costs a few milliseconds at
 * load, adds nothing to the bundle, and — because the noise is seeded — produces
 * an identical room every time a project is opened.
 *
 * A pre-delay sits in front of the convolver. The gap between the direct sound and
 * the onset of reverberation is the main cue for room *size*: in a large space the
 * first reflection genuinely arrives later. It also keeps the dry signal legible,
 * since the reverb no longer smears the attack it is reverberating.
 *
 * **Cost note.** Changing `size` or `decay` rebuilds the impulse response, which
 * allocates a buffer of `size × sampleRate × 2` samples. That is fine on a knob
 * release but wasteful during a drag, so a UI should throttle those two controls.
 */

import {
  AbstractEffect,
  createImpulseResponse,
  defineParameter,
  setParamSmooth,
  type EffectDefinition,
  type ModuleContext,
  type ModuleOptions,
} from '@/engine';

const MAX_PRE_DELAY = 0.25;

export const REVERB_PARAMETERS = [
  defineParameter({
    id: 'size',
    name: 'Size',
    min: 0.2,
    max: 6,
    defaultValue: 2.2,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({
    id: 'decay',
    name: 'Decay Shape',
    min: 0.5,
    max: 6,
    defaultValue: 2.2,
    curve: 'exponential',
  }),
  defineParameter({
    id: 'preDelay',
    name: 'Pre-Delay',
    min: 0,
    max: MAX_PRE_DELAY,
    defaultValue: 0.02,
    unit: 's',
  }),
  defineParameter({
    id: 'damping',
    name: 'Damping',
    min: 500,
    max: 16000,
    defaultValue: 7000,
    unit: 'Hz',
    curve: 'exponential',
  }),
  defineParameter({ id: 'mix', name: 'Mix', min: 0, max: 1, defaultValue: 0.25 }),
] as const;

class Reverb extends AbstractEffect {
  readonly #preDelay: DelayNode;
  readonly #convolver: ConvolverNode;
  readonly #damping: BiquadFilterNode;

  constructor(moduleContext: ModuleContext, options: ModuleOptions) {
    super('reverb', moduleContext, options, REVERB_PARAMETERS);

    const { context } = moduleContext;
    this.#preDelay = context.createDelay(MAX_PRE_DELAY);
    this.#convolver = context.createConvolver();
    this.#damping = context.createBiquadFilter();
    this.#damping.type = 'lowpass';

    // Damping sits after the convolver: one filter on the summed tail is far
    // cheaper than shaping the impulse response itself, and indistinguishable here.
    this.input.connect(this.#preDelay);
    this.#preDelay.connect(this.#convolver);
    this.#convolver.connect(this.#damping);
    this.#damping.connect(this.wet);

    this.#rebuildImpulseResponse();
    this.applyInitialValues();
  }

  protected override onParameterChange(id: string, value: number): void {
    const when = this.now();
    switch (id) {
      case 'size':
      case 'decay':
        this.#rebuildImpulseResponse();
        break;
      case 'preDelay':
        setParamSmooth(this.#preDelay.delayTime, value, when);
        break;
      case 'damping':
        setParamSmooth(this.#damping.frequency, value, when);
        break;
      case 'mix':
        this.setMix(value, when);
        break;
      default:
        break;
    }
  }

  /** Regenerates the tail from the current `size` and `decay`. */
  #rebuildImpulseResponse(): void {
    if (this.disposed) {
      return;
    }
    this.#convolver.buffer = createImpulseResponse(
      this.context,
      this.parameters.get('size'),
      this.parameters.get('decay'),
    );
  }

  protected override disconnectNodes(): void {
    this.#preDelay.disconnect();
    this.#convolver.disconnect();
    this.#damping.disconnect();
  }
}

/** Registry entry for the convolution reverb. */
export const reverbDefinition: EffectDefinition = {
  id: 'reverb',
  name: 'Reverb',
  parameters: REVERB_PARAMETERS,
  create: (context, options) => new Reverb(context, options),
};
