/**
 * One mixer channel: an instrument, its effects, and pan/level controls.
 *
 * Signal path: `instrument -> effects -> panner -> fader -> (master)`. The fader
 * is last so that level changes apply after the effects, which is what makes the
 * control behave like a mixer fader rather than an input trim — turning down a
 * track with reverb on it should quieten the reverb too.
 *
 * Muting is applied at the fader, not by skipping playback. A muted track still
 * triggers its notes, so unmuting mid-phrase reveals a note already in progress
 * rather than silence until the next one — the behaviour every DAW has, and the
 * reason mute is a mixer state and not a sequencer state.
 */

import { clamp, seconds, type ScheduledNote, type Seconds } from '@/core';

import { dbToGain, setParamSmooth } from './audio-utils';
import { EffectChain } from './EffectChain';
import type { Effect, Instrument } from './types';

/** Level at or below which a track is treated as silent. */
export const SILENCE_DB = -60;

/** Highest level a fader allows, leaving headroom before the master limiter. */
export const MAX_TRACK_DB = 6;

export interface TrackOptions {
  readonly id: string;
  readonly name?: string;
  readonly instrument: Instrument;
  readonly context: BaseAudioContext;
  /** Initial fader level in dB. 0 is unity. */
  readonly volumeDb?: number;
  /** Initial pan, −1 hard left to +1 hard right. */
  readonly pan?: number;
  readonly muted?: boolean;
}

export class Track {
  readonly id: string;
  readonly instrument: Instrument;
  readonly effects: EffectChain;

  name: string;

  readonly #context: BaseAudioContext;
  readonly #panner: StereoPannerNode;
  readonly #fader: GainNode;

  #volumeDb: number;
  #muted: boolean;
  /** Set by the mixer when another track is soloed. Not user-facing. */
  #suppressed = false;
  #disposed = false;

  constructor(options: TrackOptions) {
    this.id = options.id;
    this.name = options.name ?? options.id;
    this.instrument = options.instrument;
    this.#context = options.context;

    this.effects = new EffectChain(options.context);
    this.#panner = options.context.createStereoPanner();
    this.#fader = options.context.createGain();

    this.#volumeDb = clamp(options.volumeDb ?? 0, SILENCE_DB, MAX_TRACK_DB);
    this.#muted = options.muted ?? false;

    this.instrument.output.connect(this.effects.input);
    this.effects.output.connect(this.#panner);
    this.#panner.connect(this.#fader);

    this.#panner.pan.value = clamp(options.pan ?? 0, -1, 1);
    this.#fader.gain.value = this.#effectiveGain();
  }

  /** The track's output, connected by the engine to the master bus. */
  get output(): AudioNode {
    return this.#fader;
  }

  get volumeDb(): number {
    return this.#volumeDb;
  }

  get pan(): number {
    return this.#panner.pan.value;
  }

  get muted(): boolean {
    return this.#muted;
  }

  get suppressed(): boolean {
    return this.#suppressed;
  }

  /** Whether the track is currently passing audio. */
  get isAudible(): boolean {
    return !this.#muted && !this.#suppressed && this.#volumeDb > SILENCE_DB;
  }

  /** Sets the fader level in dB, ramped to avoid a click. */
  setVolumeDb(db: number): void {
    this.#volumeDb = clamp(db, SILENCE_DB, MAX_TRACK_DB);
    this.#applyGain();
  }

  /** Sets pan from −1 (left) to +1 (right), ramped to avoid a zipper artefact. */
  setPan(value: number): void {
    setParamSmooth(this.#panner.pan, clamp(value, -1, 1), this.#now());
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    this.#applyGain();
  }

  /** Mixer-driven suppression, used to implement solo on other tracks. */
  setSuppressed(suppressed: boolean): void {
    this.#suppressed = suppressed;
    this.#applyGain();
  }

  /** Inserts an effect into this track's chain. */
  addEffect(effect: Effect, index?: number): void {
    this.effects.add(effect, index);
  }

  removeEffect(id: string): boolean {
    return this.effects.remove(id);
  }

  /**
   * Plays a scheduled note.
   *
   * Deliberately unconditional on mute — see the note on the class.
   */
  play(note: ScheduledNote): void {
    if (this.#disposed) {
      return;
    }
    this.instrument.play(note);
  }

  /** Silences sounding voices at `when`, defaulting to now. */
  allNotesOff(when: Seconds = this.#now()): void {
    this.instrument.allNotesOff(when);
  }

  /** Tears down the instrument, the effects and the mixer nodes. */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;

    this.instrument.dispose();
    this.effects.dispose();
    this.#panner.disconnect();
    this.#fader.disconnect();
  }

  #applyGain(): void {
    setParamSmooth(this.#fader.gain, this.#effectiveGain(), this.#now());
  }

  /** Fader gain after mute and solo suppression. */
  #effectiveGain(): number {
    if (this.#muted || this.#suppressed || this.#volumeDb <= SILENCE_DB) {
      return 0;
    }
    return dbToGain(this.#volumeDb);
  }

  #now(): Seconds {
    return seconds(this.#context.currentTime);
  }
}
