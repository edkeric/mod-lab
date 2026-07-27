/**
 * The transport: musical time, tempo and the play/pause/stop state machine.
 *
 * The central design choice here is that **position is derived, never stored**.
 * A naive transport increments a counter on every tick, which accumulates
 * floating point error and drifts away from the audio hardware within minutes.
 * Instead we remember an *anchor* — the musical position at the moment playback
 * last (re)started, plus the clock time of that moment — and compute the current
 * position from the clock on demand. The transport therefore cannot drift
 * relative to its clock, and re-anchoring is the single operation that tempo
 * changes, seeking and loop wrapping all reduce to.
 */

import type { Clock } from './clock';
import { EventBus } from './EventBus';
import {
  beats,
  bpm as toBpm,
  seconds,
  secondsToBeats,
  type Beats,
  type Bpm,
  type Seconds,
} from './units';

/** Playback states. `paused` retains position, `stopped` returns to the origin. */
export type TransportState = 'stopped' | 'playing' | 'paused';

/** A musical metre, e.g. 7/8. Affects bar arithmetic and the metronome only. */
export interface TimeSignature {
  /** Beats per bar. */
  readonly numerator: number;
  /** Note value that counts as one beat (4 = quarter, 8 = eighth). */
  readonly denominator: number;
}

/** An inclusive-start, exclusive-end loop region in musical time. */
export interface LoopRegion {
  readonly start: Beats;
  readonly end: Beats;
}

/** A bar/beat/tick breakdown for display, all one-based except `tick`. */
export interface BarBeatTick {
  readonly bar: number;
  readonly beat: number;
  readonly tick: number;
}

export interface TransportEvents extends Record<string, unknown> {
  'transport:start': { position: Beats; time: Seconds };
  'transport:pause': { position: Beats };
  'transport:stop': Record<string, never>;
  'transport:seek': { position: Beats };
  'transport:tempo': { bpm: Bpm };
  'transport:timeSignature': { timeSignature: TimeSignature };
  'transport:loop': { loop: LoopRegion | undefined };
}

export interface TransportOptions {
  readonly clock: Clock;
  readonly bpm?: number;
  readonly timeSignature?: TimeSignature;
}

const DEFAULT_TIME_SIGNATURE: TimeSignature = { numerator: 4, denominator: 4 };

export class Transport {
  readonly events = new EventBus<TransportEvents>();

  readonly #clock: Clock;

  #state: TransportState = 'stopped';
  #tempo: Bpm;
  #timeSignature: TimeSignature;
  #loop: LoopRegion | undefined;

  /** Musical position at the moment playback last (re)started. */
  #anchorPosition: Beats = beats(0);
  /** Clock reading at the moment playback last (re)started. */
  #anchorTime: Seconds = seconds(0);

  constructor(options: TransportOptions) {
    this.#clock = options.clock;
    this.#tempo = toBpm(options.bpm ?? 120);
    this.#timeSignature = options.timeSignature ?? DEFAULT_TIME_SIGNATURE;
  }

  get state(): TransportState {
    return this.#state;
  }

  get isPlaying(): boolean {
    return this.#state === 'playing';
  }

  get bpm(): Bpm {
    return this.#tempo;
  }

  get timeSignature(): TimeSignature {
    return this.#timeSignature;
  }

  get loop(): LoopRegion | undefined {
    return this.#loop;
  }

  /**
   * Current musical position, wrapped into the loop region when looping.
   *
   * While stopped or paused this is the anchor; while playing it is computed
   * from the clock, so successive reads within one animation frame are
   * consistent but reads across frames advance naturally.
   */
  get position(): Beats {
    if (this.#state !== 'playing') {
      return this.#anchorPosition;
    }
    const elapsed = seconds(this.#clock.now - this.#anchorTime);
    const raw = beats(this.#anchorPosition + secondsToBeats(elapsed, this.#tempo));
    return this.#wrapIntoLoop(raw);
  }

  /** Beats per bar, accounting for the time signature's denominator. */
  get beatsPerBar(): Beats {
    const { numerator, denominator } = this.#timeSignature;
    return beats((numerator * 4) / denominator);
  }

  /** Starts or resumes playback from the current position. */
  start(): void {
    if (this.#state === 'playing') {
      return;
    }
    this.#anchor(this.#anchorPosition);
    this.#state = 'playing';
    this.events.emit('transport:start', {
      position: this.#anchorPosition,
      time: this.#anchorTime,
    });
  }

  /** Halts playback, retaining the current position. */
  pause(): void {
    if (this.#state !== 'playing') {
      return;
    }
    // Freeze the derived position *before* leaving the playing state, otherwise
    // the getter would already be reporting the stale anchor.
    const frozen = this.position;
    this.#state = 'paused';
    this.#anchorPosition = frozen;
    this.events.emit('transport:pause', { position: frozen });
  }

  /** Halts playback and returns to the loop start, or to the origin. */
  stop(): void {
    if (this.#state === 'stopped') {
      return;
    }
    this.#state = 'stopped';
    this.#anchorPosition = this.#loop?.start ?? beats(0);
    this.#anchorTime = this.#clock.now;
    this.events.emit('transport:stop', {});
  }

  /**
   * Jumps to `position`, keeping the current playback state.
   *
   * Negative positions are clamped to the origin; a position outside an active
   * loop region is wrapped into it, so seeking cannot leave the transport in a
   * state the scheduler would immediately correct.
   */
  seek(position: Beats): void {
    const target = this.#wrapIntoLoop(beats(Math.max(0, position)));
    this.#anchor(target);
    this.events.emit('transport:seek', { position: target });
  }

  /**
   * Changes tempo, re-anchoring so the current position is preserved.
   *
   * Without re-anchoring, doubling the tempo would retroactively reinterpret all
   * elapsed time and make the playhead jump.
   */
  setBpm(value: number): void {
    const next = toBpm(value);
    if (next === this.#tempo) {
      return;
    }
    if (this.#state === 'playing') {
      this.#anchor(this.position);
    }
    this.#tempo = next;
    this.events.emit('transport:tempo', { bpm: next });
  }

  setTimeSignature(timeSignature: TimeSignature): void {
    const { numerator, denominator } = timeSignature;
    if (!Number.isInteger(numerator) || numerator < 1) {
      throw new RangeError(`Time signature numerator must be a positive integer, got ${numerator}`);
    }
    if (![1, 2, 4, 8, 16, 32].includes(denominator)) {
      throw new RangeError(`Unsupported time signature denominator: ${denominator}`);
    }
    this.#timeSignature = timeSignature;
    this.events.emit('transport:timeSignature', { timeSignature });
  }

  /** Enables looping over `region`, or disables it when passed `undefined`. */
  setLoop(region: LoopRegion | undefined): void {
    if (region && region.end <= region.start) {
      throw new RangeError(`Loop end (${region.end}) must exceed loop start (${region.start})`);
    }
    this.#loop = region;
    // Re-anchor so a playhead now outside the region is pulled inside it.
    if (this.#state === 'playing') {
      this.#anchor(this.#wrapIntoLoop(this.position));
    } else if (region && this.#anchorPosition >= region.end) {
      this.#anchorPosition = region.start;
    }
    this.events.emit('transport:loop', { loop: region });
  }

  /** Converts a musical position into a display-friendly bar/beat/tick triple. */
  toBarBeatTick(position: Beats = this.position, ppqn = 96): BarBeatTick {
    const perBar = this.beatsPerBar;
    const bar = Math.floor(position / perBar);
    const beatInBar = position - bar * perBar;
    const beat = Math.floor(beatInBar);
    return {
      bar: bar + 1,
      beat: beat + 1,
      tick: Math.round((beatInBar - beat) * ppqn),
    };
  }

  /** Records a new anchor pair from `position` and the current clock reading. */
  #anchor(position: Beats): void {
    this.#anchorPosition = position;
    this.#anchorTime = this.#clock.now;
  }

  /** Folds a position into the active loop region, if any. */
  #wrapIntoLoop(position: Beats): Beats {
    const loop = this.#loop;
    if (!loop || position < loop.end) {
      return position;
    }
    const length = loop.end - loop.start;
    return beats(loop.start + ((position - loop.start) % length));
  }
}
