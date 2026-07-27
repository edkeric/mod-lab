/**
 * Low-level helpers shared by every module.
 *
 * Web Audio has a handful of sharp edges that bite once per project and are
 * easily forgotten; each is handled once here rather than in every module:
 *
 * - `exponentialRampToValueAtTime` throws on a target of zero, so fading to
 *   silence must aim at {@link MIN_GAIN} instead. Exponential fades are used
 *   because loudness is perceived logarithmically — a linear fade to zero sounds
 *   like it stops abruptly at the end.
 * - Scheduled ramps on an `AudioParam` persist. Starting a new envelope without
 *   clearing the old one produces a voice that ignores its own attack.
 * - Randomness for noise and reverb tails is *seeded*, so a project sounds
 *   identical on every load and buffer contents can be asserted in tests.
 */

import { seconds, type Seconds } from '@/core';

/**
 * Smallest gain used as an exponential ramp target.
 *
 * −80 dB: inaudible, but non-zero, which exponential ramps require.
 */
export const MIN_GAIN = 1e-4;

/** Shortest ramp applied to a parameter, to avoid audible clicks on a step change. */
export const CLICK_FREE_RAMP = 0.005;

/** A classic four-stage amplitude envelope. Times are in seconds. */
export interface AdsrEnvelope {
  readonly attack: number;
  readonly decay: number;
  /** Level held after decay, as a fraction of the peak, in [0, 1]. */
  readonly sustain: number;
  readonly release: number;
}

/** Converts decibels to a linear gain factor. 0 dB is unity. */
export function dbToGain(db: number): number {
  return 10 ** (db / 20);
}

/** Converts a linear gain factor to decibels, flooring at {@link MIN_GAIN}. */
export function gainToDb(gain: number): number {
  return 20 * Math.log10(Math.max(gain, MIN_GAIN));
}

/**
 * Sets a parameter with a short ramp instead of a jump.
 *
 * A discontinuity in a gain or frequency parameter is audible as a click, which
 * is why even an "instant" parameter change is given a few milliseconds.
 */
export function setParamSmooth(
  param: AudioParam,
  value: number,
  when: Seconds,
  rampTime = CLICK_FREE_RAMP,
): void {
  param.cancelScheduledValues(when);
  param.setValueAtTime(param.value, when);
  param.linearRampToValueAtTime(value, when + rampTime);
}

/**
 * Clears pending automation on a parameter, holding its current value.
 *
 * `cancelAndHoldAtTime` is the correct primitive but is still missing in some
 * browsers, so a manual hold is used as a fallback. Without this, a note
 * released mid-attack would continue rising to its old target.
 */
export function cancelAndHold(param: AudioParam, when: Seconds): void {
  const holdable = param as AudioParam & {
    cancelAndHoldAtTime?: (when: number) => AudioParam;
  };

  if (typeof holdable.cancelAndHoldAtTime === 'function') {
    holdable.cancelAndHoldAtTime(when);
    return;
  }

  const held = param.value;
  param.cancelScheduledValues(when);
  param.setValueAtTime(held, when);
}

/**
 * Schedules the attack and decay stages of an envelope onto a gain parameter.
 *
 * Starts from {@link MIN_GAIN} rather than 0 so the following stages may use
 * exponential ramps throughout.
 */
export function scheduleAttack(
  param: AudioParam,
  when: Seconds,
  peak: number,
  envelope: AdsrEnvelope,
): void {
  const attackEnd = when + Math.max(envelope.attack, CLICK_FREE_RAMP);
  const sustainLevel = Math.max(peak * envelope.sustain, MIN_GAIN);

  param.cancelScheduledValues(when);
  param.setValueAtTime(MIN_GAIN, when);
  param.exponentialRampToValueAtTime(Math.max(peak, MIN_GAIN), attackEnd);

  if (envelope.decay > 0) {
    param.exponentialRampToValueAtTime(sustainLevel, attackEnd + envelope.decay);
  }
}

/**
 * Schedules the release stage, returning the instant the voice falls silent.
 *
 * The returned time is what a voice pool needs in order to know when the voice's
 * nodes may be torn down — stopping an oscillator before its release has finished
 * truncates the tail audibly.
 */
export function scheduleRelease(
  param: AudioParam,
  when: Seconds,
  envelope: AdsrEnvelope,
): Seconds {
  const releaseTime = Math.max(envelope.release, CLICK_FREE_RAMP);
  cancelAndHold(param, when);
  param.exponentialRampToValueAtTime(MIN_GAIN, when + releaseTime);
  return seconds(when + releaseTime);
}

/**
 * A small, fast, seeded PRNG (mulberry32).
 *
 * Deterministic by design: reverb impulse responses and noise buffers are
 * generated from it, so a saved project sounds byte-identical when reopened, and
 * a test can assert on generated samples.
 */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generates a buffer of white noise, in [-1, 1]. */
export function createNoiseBuffer(
  context: BaseAudioContext,
  durationSeconds = 2,
  seed = 0x5eed,
): AudioBuffer {
  const length = Math.max(1, Math.floor(context.sampleRate * durationSeconds));
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  const random = createRandom(seed);

  for (let i = 0; i < length; i += 1) {
    samples[i] = random() * 2 - 1;
  }
  return buffer;
}

/**
 * Generates a stereo impulse response for a convolution reverb.
 *
 * Noise shaped by an exponential decay is the standard cheap approximation of a
 * room: the ear reads the decay envelope as room size and the stereo decorrelation
 * as width. `decay` above 1 makes the tail die faster than exponentially, which
 * sounds like a more absorbent room.
 */
export function createImpulseResponse(
  context: BaseAudioContext,
  durationSeconds = 2,
  decay = 2,
  seed = 0xbeef,
): AudioBuffer {
  const length = Math.max(1, Math.floor(context.sampleRate * durationSeconds));
  const buffer = context.createBuffer(2, length, context.sampleRate);
  const random = createRandom(seed);

  for (let channel = 0; channel < 2; channel += 1) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      const progress = i / length;
      samples[i] = (random() * 2 - 1) * (1 - progress) ** decay;
    }
  }
  return buffer;
}

/**
 * Builds a waveshaper curve for soft-clipping distortion.
 *
 * `tanh`-like saturation rather than hard clipping: hard clipping generates
 * aliasing that sounds like digital harshness, whereas a smooth curve adds
 * harmonics the ear reads as warmth.
 */
export function createSaturationCurve(
  amount: number,
  resolution = 1024,
): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(resolution);
  const drive = Math.max(amount, 0);

  for (let i = 0; i < resolution; i += 1) {
    const x = (i / (resolution - 1)) * 2 - 1;
    curve[i] = drive === 0 ? x : Math.tanh(x * (1 + drive * 10)) / Math.tanh(1 + drive * 10);
  }
  return curve;
}
