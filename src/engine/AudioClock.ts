/**
 * The authoritative clock for scheduling audio.
 *
 * `AudioContext.currentTime` is the only timeline the audio hardware schedules
 * against, and it is the only one that stays in step with the samples actually
 * being produced. `performance.now()` and `Date.now()` drift relative to it,
 * because the audio device's crystal is not the system clock — a discrepancy that
 * accumulates into audible timing error over minutes of playback.
 *
 * This is the sole place in the project where the two worlds meet: everything
 * upstream depends on the `Clock` interface from `core`, so the timing model
 * remains testable with a clock a test can step by hand.
 */

import { seconds, type Clock, type Seconds } from '@/core';

export class AudioContextClock implements Clock {
  readonly #context: BaseAudioContext;

  constructor(context: BaseAudioContext) {
    this.#context = context;
  }

  get now(): Seconds {
    return seconds(this.#context.currentTime);
  }

  /** Sample rate of the underlying context, in Hz. */
  get sampleRate(): number {
    return this.#context.sampleRate;
  }
}
