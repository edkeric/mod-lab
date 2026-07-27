/**
 * A generative note source: an arpeggiator.
 *
 * This module exists to demonstrate that {@link NoteSource} is genuinely open. It
 * stores no notes at all — it *computes* them from a chord, a direction and a rate
 * — yet the scheduler consumes it through exactly the same interface as a stored
 * {@link Pattern} and cannot tell the two apart. Nothing in `core` or `engine`
 * needed changing to add it.
 *
 * The interesting constraint is the contract's purity requirement: querying the
 * same window twice must yield the same notes. That rules out the obvious
 * implementation — a cursor advanced on each call — because a seek would desynchronise
 * it, and it rules out `Math.random()` in the random mode. Both are solved the same
 * way: every note is a pure function of its **absolute step index**, derived from
 * the window's position on the timeline. Randomness comes from a seeded generator
 * keyed by that index, so "random" is reproducible, survives a seek, and sounds
 * identical every time the project is played.
 */

import {
  beats,
  clamp,
  createRandom,
  midiNote,
  type Beats,
  type MidiNote,
  type NoteEvent,
  type NoteSource,
  type ScheduleWindow,
} from '@/core';
import { SEMITONES_PER_OCTAVE } from '@/theory';

/** The order in which an arpeggio walks its chord. */
export type ArpDirection = 'up' | 'down' | 'upDown' | 'downUp' | 'random';

export const ARP_DIRECTIONS: readonly ArpDirection[] = [
  'up',
  'down',
  'upDown',
  'downUp',
  'random',
];

export interface ArpeggiatorOptions {
  readonly id: string;
  readonly trackId: string;
  /** Chord to arpeggiate, as MIDI notes. Order is irrelevant; it is sorted. */
  readonly notes?: readonly MidiNote[];
  readonly direction?: ArpDirection;
  /** Steps per beat. 4 gives sixteenth notes in 4/4. */
  readonly rate?: number;
  /** How many octaves the arpeggio spans, including the original. */
  readonly octaves?: number;
  /** Note length as a fraction of one step, in (0, 1]. */
  readonly gate?: number;
  readonly velocity?: number;
  readonly enabled?: boolean;
  /** Seed for `random` direction. Same seed, same sequence, every time. */
  readonly seed?: number;
}

export class Arpeggiator implements NoteSource {
  readonly id: string;
  readonly trackId: string;

  #notes: MidiNote[];
  #direction: ArpDirection;
  #rate: number;
  #octaves: number;
  #gate: number;
  #velocity: number;
  #enabled: boolean;
  #seed: number;

  constructor(options: ArpeggiatorOptions) {
    this.id = options.id;
    this.trackId = options.trackId;
    this.#notes = [...(options.notes ?? [])].sort((a, b) => a - b);
    this.#direction = options.direction ?? 'up';
    this.#rate = options.rate ?? 4;
    this.#octaves = options.octaves ?? 1;
    this.#gate = clamp(options.gate ?? 0.5, 0.01, 1);
    this.#velocity = clamp(options.velocity ?? 0.8, 0, 1);
    this.#enabled = options.enabled ?? true;
    this.#seed = options.seed ?? 0x41525047;

    this.#validate();
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get notes(): readonly MidiNote[] {
    return [...this.#notes];
  }

  get direction(): ArpDirection {
    return this.#direction;
  }

  get rate(): number {
    return this.#rate;
  }

  get octaves(): number {
    return this.#octaves;
  }

  get gate(): number {
    return this.#gate;
  }

  /** Musical length of one arpeggio step. */
  get stepDuration(): Beats {
    return beats(1 / this.#rate);
  }

  /**
   * Number of steps before the sequence repeats.
   *
   * `upDown` and `downUp` fold back without repeating the turning points, giving
   * `2n − 2` rather than `2n` — playing the top note twice in a row is the classic
   * giveaway of a naively implemented arpeggiator.
   */
  get cycleLength(): number {
    const span = this.#notes.length * this.#octaves;
    if (span === 0) {
      return 0;
    }
    if (this.#direction === 'upDown' || this.#direction === 'downUp') {
      return Math.max(1, span * 2 - 2);
    }
    return span;
  }

  setNotes(notes: readonly MidiNote[]): void {
    this.#notes = [...notes].sort((a, b) => a - b);
  }

  setDirection(direction: ArpDirection): void {
    this.#direction = direction;
  }

  setRate(rate: number): void {
    this.#rate = rate;
    this.#validate();
  }

  setOctaves(octaves: number): void {
    this.#octaves = octaves;
    this.#validate();
  }

  setGate(gate: number): void {
    this.#gate = clamp(gate, 0.01, 1);
  }

  setVelocity(velocity: number): void {
    this.#velocity = clamp(velocity, 0, 1);
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  /**
   * Generates the notes falling inside `window`.
   *
   * Steps are identified by absolute index on the timeline, which is what makes the
   * result independent of call history.
   */
  notesInWindow(window: ScheduleWindow): readonly NoteEvent[] {
    if (this.#notes.length === 0) {
      return [];
    }

    const stepLength = 1 / this.#rate;
    // Generous bounds, exact membership test — see the equivalent note on Pattern.
    // A tolerance here would be larger than the floating-point error it corrects and
    // would silently drop a step landing just under a window boundary.
    const firstStep = Math.floor(window.startBeat / stepLength);
    const lastStep = Math.ceil(window.endBeat / stepLength);

    const notes: NoteEvent[] = [];
    for (let step = firstStep; step <= lastStep; step += 1) {
      const beat = step * stepLength;
      if (beat < window.startBeat || beat >= window.endBeat) {
        continue;
      }

      notes.push({
        trackId: this.trackId,
        pitch: this.pitchAtStep(step),
        velocity: this.#velocity,
        beat: beats(beat),
        duration: beats(stepLength * this.#gate),
      });
    }
    return notes;
  }

  /**
   * The pitch this arpeggiator plays at absolute step `step`.
   *
   * Public because it is the whole behaviour of the module and is worth being able
   * to assert directly, and because a UI can use it to draw the pattern the
   * arpeggiator is about to play.
   */
  pitchAtStep(step: number): MidiNote {
    const chordSize = this.#notes.length;
    const span = chordSize * this.#octaves;

    const position = this.#positionInCycle(step, span);
    const octaveOffset = Math.floor(position / chordSize) * SEMITONES_PER_OCTAVE;
    const base = this.#notes[position % chordSize] ?? this.#notes[0];

    return midiNote((base ?? 60) + octaveOffset);
  }

  /** Maps an absolute step onto an index in `[0, span)` according to direction. */
  #positionInCycle(step: number, span: number): number {
    if (span <= 1) {
      return 0;
    }

    switch (this.#direction) {
      case 'up':
        return modulo(step, span);

      case 'down':
        return span - 1 - modulo(step, span);

      case 'upDown': {
        // Fold a 2n−2 cycle back on itself: 0,1,2,3,2,1 for n=4.
        const cycle = span * 2 - 2;
        const phase = modulo(step, cycle);
        return phase < span ? phase : cycle - phase;
      }

      case 'downUp': {
        const cycle = span * 2 - 2;
        const phase = modulo(step, cycle);
        return phase < span ? span - 1 - phase : phase - cycle + span - 1;
      }

      case 'random': {
        // Seeded by the absolute step index, so the sequence is reproducible and
        // unaffected by seeking — see the note on the class.
        const random = createRandom(this.#seed + step * 2654435761);
        return Math.min(span - 1, Math.floor(random() * span));
      }
    }
  }

  #validate(): void {
    if (!Number.isFinite(this.#rate) || this.#rate <= 0) {
      throw new RangeError(`Arpeggiator rate must be positive, received ${this.#rate}`);
    }
    if (!Number.isInteger(this.#octaves) || this.#octaves < 1) {
      throw new RangeError(
        `Arpeggiator octaves must be a positive integer, received ${this.#octaves}`,
      );
    }
  }
}

/** Always-positive modulo, unlike the `%` operator. */
function modulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}
