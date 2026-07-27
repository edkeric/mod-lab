/**
 * A looping step pattern.
 *
 * The familiar drum-machine grid: a fixed number of evenly spaced steps, each
 * either silent or carrying a note. Stored in musical time only — a pattern has no
 * idea what tempo it will be played at, so changing the tempo reinterprets the
 * whole arrangement without touching a single step.
 *
 * A pattern is a {@link NoteSource}, so the scheduler consumes it directly. The
 * only obligation that imposes is purity with respect to the window: asking twice
 * for the same window must give the same notes, because a seek can legitimately
 * cause a re-query. That is why looping is computed from the window's absolute
 * position rather than from an internal cursor — there is no cursor to get out of
 * step.
 */

import {
  beats,
  clamp,
  EventBus,
  midiNote,
  type Beats,
  type MidiNote,
  type NoteEvent,
  type NoteSource,
  type ScheduleWindow,
} from '@/core';

/** One filled step. A silent step is represented by `undefined`, not a flag. */
export interface Step {
  readonly pitch: MidiNote;
  /** Normalised loudness in [0, 1]. */
  readonly velocity: number;
  /** Length in steps. 1 is a single step; 4 ties across four. */
  readonly length: number;
}

export interface PatternEvents extends Record<string, unknown> {
  'pattern:step': { index: number; step: Step | undefined };
  'pattern:resized': { stepCount: number };
  'pattern:enabled': { enabled: boolean };
}

export interface PatternOptions {
  readonly id: string;
  /** Which instrument the notes are addressed to. */
  readonly trackId: string;
  readonly name?: string;
  /** Pattern length in beats. Also the loop length. */
  readonly lengthBeats?: number;
  /** Grid resolution. 4 gives sixteenth notes in 4/4. */
  readonly stepsPerBeat?: number;
  readonly enabled?: boolean;
}

export class Pattern implements NoteSource {
  readonly events = new EventBus<PatternEvents>();

  readonly id: string;
  readonly trackId: string;

  name: string;

  #lengthBeats: number;
  #stepsPerBeat: number;
  #steps: (Step | undefined)[];
  #enabled: boolean;

  constructor(options: PatternOptions) {
    this.id = options.id;
    this.trackId = options.trackId;
    this.name = options.name ?? options.id;
    this.#enabled = options.enabled ?? true;

    this.#lengthBeats = options.lengthBeats ?? 4;
    this.#stepsPerBeat = options.stepsPerBeat ?? 4;
    this.#validateGrid(this.#lengthBeats, this.#stepsPerBeat);

    this.#steps = new Array<Step | undefined>(this.stepCount).fill(undefined);
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get lengthBeats(): Beats {
    return beats(this.#lengthBeats);
  }

  get stepsPerBeat(): number {
    return this.#stepsPerBeat;
  }

  /** Total steps in the grid. */
  get stepCount(): number {
    return Math.round(this.#lengthBeats * this.#stepsPerBeat);
  }

  /** Musical length of one step. */
  get stepDuration(): Beats {
    return beats(1 / this.#stepsPerBeat);
  }

  /** The steps, as a copy. Silent steps are `undefined`. */
  get steps(): readonly (Step | undefined)[] {
    return [...this.#steps];
  }

  /** How many steps carry a note. */
  get filledCount(): number {
    return this.#steps.reduce((total, step) => (step ? total + 1 : total), 0);
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.#enabled) {
      return;
    }
    this.#enabled = enabled;
    this.events.emit('pattern:enabled', { enabled });
  }

  getStep(index: number): Step | undefined {
    return this.#steps[index];
  }

  /**
   * Writes a step, normalising its contents.
   *
   * Velocity is clamped and length forced to at least one step, so a UI or a
   * loaded file cannot produce a note of zero length that plays inaudibly and
   * looks like a bug in the scheduler.
   */
  setStep(index: number, step: Step): void {
    this.#assertIndex(index);
    const normalised: Step = {
      pitch: midiNote(step.pitch),
      velocity: clamp(step.velocity, 0, 1),
      length: Math.max(1, Math.round(step.length)),
    };
    this.#steps[index] = normalised;
    this.events.emit('pattern:step', { index, step: normalised });
  }

  clearStep(index: number): void {
    this.#assertIndex(index);
    this.#steps[index] = undefined;
    this.events.emit('pattern:step', { index, step: undefined });
  }

  /**
   * Toggles a step on or off.
   *
   * When switching a step on, `template` supplies the note; it defaults to a
   * middle C at a musical mezzo-forte, which is what a grid editor wants when the
   * user clicks an empty cell.
   */
  toggleStep(index: number, template?: Partial<Step>): boolean {
    this.#assertIndex(index);
    if (this.#steps[index]) {
      this.clearStep(index);
      return false;
    }
    this.setStep(index, {
      pitch: template?.pitch ?? midiNote(60),
      velocity: template?.velocity ?? 0.8,
      length: template?.length ?? 1,
    });
    return true;
  }

  /** Removes every note, keeping the grid size. */
  clear(): void {
    for (let index = 0; index < this.#steps.length; index += 1) {
      if (this.#steps[index]) {
        this.clearStep(index);
      }
    }
  }

  /**
   * Changes the grid, preserving notes by musical position.
   *
   * Notes are re-placed by *where they sound*, not by step index. Doubling the
   * resolution therefore keeps the rhythm intact instead of compressing it into the
   * first half of the pattern — the behaviour anyone changing resolution expects,
   * and the reason this is not simply an array resize.
   */
  resize(lengthBeats: number, stepsPerBeat = this.#stepsPerBeat): void {
    this.#validateGrid(lengthBeats, stepsPerBeat);

    const positioned = this.#steps
      .map((step, index) => ({ step, beat: index / this.#stepsPerBeat }))
      .filter((entry): entry is { step: Step; beat: number } => entry.step !== undefined);

    this.#lengthBeats = lengthBeats;
    this.#stepsPerBeat = stepsPerBeat;
    this.#steps = new Array<Step | undefined>(this.stepCount).fill(undefined);

    for (const { step, beat } of positioned) {
      const index = Math.round(beat * stepsPerBeat);
      if (index >= 0 && index < this.#steps.length) {
        this.#steps[index] = step;
      }
    }

    this.events.emit('pattern:resized', { stepCount: this.stepCount });
  }

  /**
   * Notes starting inside `window`.
   *
   * Loop repetitions are derived from the window's absolute position, so the
   * result depends only on the argument — the purity the {@link NoteSource}
   * contract requires.
   */
  notesInWindow(window: ScheduleWindow): readonly NoteEvent[] {
    const notes: NoteEvent[] = [];
    const length = this.#lengthBeats;

    // The repetition bounds are deliberately generous — an extra iteration costs
    // nothing, since scheduler windows span a fraction of a beat. Membership is
    // decided solely by the exact half-open test below, so there is no tolerance
    // value that could disagree with it and drop or duplicate a step.
    const firstRepetition = Math.floor(window.startBeat / length);
    const lastRepetition = Math.floor(window.endBeat / length);

    for (let repetition = firstRepetition; repetition <= lastRepetition; repetition += 1) {
      const base = repetition * length;

      for (let index = 0; index < this.#steps.length; index += 1) {
        const step = this.#steps[index];
        if (!step) {
          continue;
        }

        const beat = base + index / this.#stepsPerBeat;
        if (beat < window.startBeat || beat >= window.endBeat) {
          continue;
        }

        notes.push({
          trackId: this.trackId,
          pitch: step.pitch,
          velocity: step.velocity,
          beat: beats(beat),
          duration: beats(step.length / this.#stepsPerBeat),
        });
      }
    }

    return notes;
  }

  #assertIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.#steps.length) {
      throw new RangeError(
        `Step index ${index} out of range for a ${this.#steps.length}-step pattern`,
      );
    }
  }

  #validateGrid(lengthBeats: number, stepsPerBeat: number): void {
    if (!Number.isFinite(lengthBeats) || lengthBeats <= 0) {
      throw new RangeError(`Pattern length must be positive, received ${lengthBeats}`);
    }
    if (!Number.isInteger(stepsPerBeat) || stepsPerBeat < 1) {
      throw new RangeError(`stepsPerBeat must be a positive integer, received ${stepsPerBeat}`);
    }
    // The grid must come out to a whole number of steps, allowing for the float
    // error in something like 1.5 beats at 4 steps per beat.
    const totalSteps = lengthBeats * stepsPerBeat;
    if (Math.abs(totalSteps - Math.round(totalSteps)) > 1e-6) {
      throw new RangeError(
        `Pattern length ${lengthBeats} does not divide evenly into ${stepsPerBeat} steps per beat`,
      );
    }
  }
}
