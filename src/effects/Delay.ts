/**
 * A feedback delay with a damped repeat path.
 *
 * The damping filter inside the feedback loop is what separates a usable delay
 * from an annoying one. Without it every repeat is as bright as the original, so a
 * long feedback setting piles up hissy copies that fight the dry signal. Rolling
 * off the top of each repeat imitates air absorption, and the echoes recede into
 * the background the way distant sound actually does.
 *
 * Feedback is capped below 1. At or above unity the loop gains energy on every
 * pass and runs away to full scale within seconds — the classic way to discover
 * that your limiter was doing more work than you thought.
 */

import {
  AbstractEffect,
  defineParameter,
  setParamSmooth,
  type EffectDefinition,
  type ModuleContext,
  type ModuleOptions,
} from '@/engine';

/** Longest delay the node can hold, in seconds. Fixed at construction. */
const MAX_DELAY_TIME = 4;

export const DELAY_PARAMETERS = [
  defineParameter({
    id: 'time',
    name: 'Time',
    min: 0.01,
    max: 2,
    defaultValue: 0.375,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({
    id: 'feedback',
    name: 'Feedback',
    min: 0,
    // Deliberately below 1: unity feedback is a runaway loop, not a long delay.
    max: 0.92,
    defaultValue: 0.4,
  }),
  defineParameter({
    id: 'damping',
    name: 'Damping',
    min: 300,
    max: 16000,
    defaultValue: 3200,
    unit: 'Hz',
    curve: 'exponential',
  }),
  defineParameter({ id: 'mix', name: 'Mix', min: 0, max: 1, defaultValue: 0.3 }),
] as const;

class Delay extends AbstractEffect {
  readonly #delay: DelayNode;
  readonly #feedback: GainNode;
  readonly #damping: BiquadFilterNode;

  constructor(moduleContext: ModuleContext, options: ModuleOptions) {
    super('delay', moduleContext, options, DELAY_PARAMETERS);

    const { context } = moduleContext;
    this.#delay = context.createDelay(MAX_DELAY_TIME);
    this.#feedback = context.createGain();
    this.#damping = context.createBiquadFilter();
    this.#damping.type = 'lowpass';

    // Wet path, and the loop: each repeat is filtered before being fed back, so
    // damping compounds over successive repeats rather than applying once.
    this.input.connect(this.#delay);
    this.#delay.connect(this.#damping);
    this.#damping.connect(this.wet);
    this.#damping.connect(this.#feedback);
    this.#feedback.connect(this.#delay);

    this.applyInitialValues();
  }

  protected override onParameterChange(id: string, value: number): void {
    const when = this.now();
    switch (id) {
      case 'time':
        setParamSmooth(this.#delay.delayTime, value, when);
        break;
      case 'feedback':
        setParamSmooth(this.#feedback.gain, value, when);
        break;
      case 'damping':
        setParamSmooth(this.#damping.frequency, value, when);
        break;
      case 'mix':
        this.setMix(value, when);
        break;
      default:
        // Unknown ids are ignored by contract; see AbstractModule.
        break;
    }
  }

  protected override disconnectNodes(): void {
    this.#delay.disconnect();
    this.#feedback.disconnect();
    this.#damping.disconnect();
  }
}

/** Registry entry for the feedback delay. */
export const delayDefinition: EffectDefinition = {
  id: 'delay',
  name: 'Delay',
  parameters: DELAY_PARAMETERS,
  create: (context, options) => new Delay(context, options),
};
