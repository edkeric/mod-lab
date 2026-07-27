/**
 * Musical and physical time units.
 *
 * Sequencers deal with at least three notions of "time" at once: wall-clock
 * seconds (what the audio hardware understands), beats (what musicians
 * understand) and ticks (an integer grid used for storage and quantisation).
 * Mixing them up is the single most common source of timing bugs, and plain
 * `number` parameters give the compiler no way to help.
 *
 * We therefore *brand* each unit. A `Seconds` is still a `number` at runtime —
 * zero overhead — but the type system refuses to substitute one unit for
 * another. Conversions must go through the explicit functions below, which is
 * exactly where the tempo dependency becomes visible.
 */

declare const unitBrand: unique symbol;

/** Phantom marker that makes structurally identical numbers nominally distinct. */
type Unit<TName extends string> = { readonly [unitBrand]: TName };

/** Wall-clock time, in seconds, on the audio hardware's timeline. */
export type Seconds = number & Unit<'Seconds'>;

/** Musical time, in quarter notes. Tempo-relative. */
export type Beats = number & Unit<'Beats'>;

/** Integer musical time on the {@link PPQN} grid. Tempo-relative. */
export type Ticks = number & Unit<'Ticks'>;

/** Tempo, in quarter notes per minute. */
export type Bpm = number & Unit<'Bpm'>;

/**
 * A MIDI note number: 0–127, where 69 is A4 = 440 Hz.
 *
 * Branded separately from {@link Hertz} because the two are related by a
 * logarithm, and silently passing a frequency where a note number is expected
 * produces audio that is wrong but not obviously wrong — the worst kind of bug
 * to track down by ear.
 */
export type MidiNote = number & Unit<'MidiNote'>;

/** A frequency in cycles per second. */
export type Hertz = number & Unit<'Hertz'>;

/**
 * Pulses per quarter note — the resolution of the integer tick grid.
 *
 * 96 divides evenly by 2, 3, 4, 6, 8, 12, 16, 24 and 32, so triplets,
 * sixteenths and swing all land on exact integers. Floating point drift in
 * stored patterns is thereby avoided entirely.
 */
export const PPQN = 96;

/** Tempo bounds. Outside this range the scheduler's lookahead maths degrades. */
export const MIN_BPM = 20;
export const MAX_BPM = 300;

/** Inclusive MIDI note-number bounds, as fixed by the MIDI specification. */
export const MIN_MIDI_NOTE = 0;
export const MAX_MIDI_NOTE = 127;

/** The reference pitch: MIDI note 69 (A4) sounds at 440 Hz. */
export const A4_MIDI_NOTE = 69;
export const A4_FREQUENCY = 440;

/** Lifts a raw number into {@link Seconds}. */
export function seconds(value: number): Seconds {
  return value as Seconds;
}

/** Lifts a raw number into {@link Beats}. */
export function beats(value: number): Beats {
  return value as Beats;
}

/** Lifts a raw number into {@link Ticks}, rounding to the integer grid. */
export function ticks(value: number): Ticks {
  return Math.round(value) as Ticks;
}

/**
 * Lifts a raw number into {@link Bpm}, clamped to [{@link MIN_BPM},
 * {@link MAX_BPM}].
 *
 * Clamping rather than throwing is deliberate: tempo commonly arrives from a
 * slider or an automation curve, where a value a hair outside the range should
 * saturate, not crash the audio thread.
 */
export function bpm(value: number): Bpm {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Tempo must be a finite number, received ${String(value)}`);
  }
  return clamp(value, MIN_BPM, MAX_BPM) as Bpm;
}

/**
 * Lifts a raw number into {@link MidiNote}, clamped to the legal MIDI range.
 *
 * Fractional values are preserved: transposing by a non-integer number of
 * semitones (pitch bend, microtonal scales) is legitimate, and the conversion to
 * frequency handles it continuously.
 */
export function midiNote(value: number): MidiNote {
  if (!Number.isFinite(value)) {
    throw new RangeError(`MIDI note must be a finite number, received ${String(value)}`);
  }
  return clamp(value, MIN_MIDI_NOTE, MAX_MIDI_NOTE) as MidiNote;
}

/** Lifts a raw number into {@link Hertz}. */
export function hertz(value: number): Hertz {
  return value as Hertz;
}

/**
 * Converts a MIDI note number to its frequency in equal temperament.
 *
 * Twelve semitones double the frequency, hence the power of two over 12.
 */
export function midiNoteToFrequency(note: MidiNote): Hertz {
  return hertz(A4_FREQUENCY * 2 ** ((note - A4_MIDI_NOTE) / 12));
}

/** Inverse of {@link midiNoteToFrequency}. May return a fractional note. */
export function frequencyToMidiNote(frequency: Hertz): MidiNote {
  if (frequency <= 0) {
    throw new RangeError(`Frequency must be positive, received ${frequency}`);
  }
  return midiNote(A4_MIDI_NOTE + 12 * Math.log2(frequency / A4_FREQUENCY));
}

/** Duration of one quarter note at the given tempo. */
export function beatDuration(tempo: Bpm): Seconds {
  return seconds(60 / tempo);
}

/** Converts musical time to wall-clock time at a fixed tempo. */
export function beatsToSeconds(position: Beats, tempo: Bpm): Seconds {
  return seconds(position * (60 / tempo));
}

/** Converts wall-clock time to musical time at a fixed tempo. */
export function secondsToBeats(duration: Seconds, tempo: Bpm): Beats {
  return beats(duration * (tempo / 60));
}

/** Converts musical time to the integer tick grid. */
export function beatsToTicks(position: Beats): Ticks {
  return ticks(position * PPQN);
}

/** Converts integer ticks back to (possibly fractional) beats. */
export function ticksToBeats(position: Ticks): Beats {
  return beats(position / PPQN);
}

/** Restricts `value` to the inclusive range [`min`, `max`]. */
export function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    throw new RangeError(`Invalid clamp range: min ${min} exceeds max ${max}`);
  }
  return Math.min(Math.max(value, min), max);
}

/**
 * Snaps a musical position to the nearest multiple of `grid`.
 *
 * Used by the quantiser and by the sequencer when recording live input.
 */
export function quantize(position: Beats, grid: Beats): Beats {
  if (grid <= 0) {
    throw new RangeError(`Quantisation grid must be positive, received ${grid}`);
  }
  return beats(Math.round(position / grid) * grid);
}
