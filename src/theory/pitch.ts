/**
 * Pitch naming and spelling.
 *
 * Converts between MIDI note numbers and the names musicians actually use.
 * Two details matter and are easy to get wrong:
 *
 * - **Octave numbering.** This module follows scientific pitch notation, where
 *   MIDI 60 is C4. Some hardware calls that C3. Picking one convention and
 *   stating it in one place avoids an off-by-an-octave bug spreading through the
 *   UI.
 * - **Enharmonic spelling.** C♯ and D♭ are the same key on a keyboard but not
 *   the same thing on a staff. A note number cannot tell you which spelling was
 *   intended, so naming takes an explicit preference rather than guessing.
 */

import { midiNote, type MidiNote } from '@/core/units';

/** A pitch class: 0 = C, 1 = C♯/D♭, … 11 = B. Octave-independent. */
export type PitchClass = number;

/** Number of semitones in an octave. */
export const SEMITONES_PER_OCTAVE = 12;

/** MIDI note number of C4 under scientific pitch notation. */
export const MIDDLE_C = 60;

export const NOTE_NAMES_SHARP = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

export const NOTE_NAMES_FLAT = [
  'C',
  'Db',
  'D',
  'Eb',
  'E',
  'F',
  'Gb',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

/** Semitone offset of each natural note above C. */
const NATURAL_OFFSETS: Readonly<Record<string, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

/** How each accepted accidental character shifts a pitch. */
const ACCIDENTAL_OFFSETS: Readonly<Record<string, number>> = {
  '#': 1,
  '♯': 1,
  b: -1,
  '♭': -1,
  '♮': 0,
};

/**
 * `<letter><accidentals><octave>` — e.g. `C4`, `F#-1`, `Bbb3`, `A♯2`.
 *
 * Repeated accidentals are allowed because double sharps and flats occur in real
 * scores; a negative octave is allowed because MIDI 0 is C-1.
 */
const NOTE_NAME_PATTERN = /^([A-Ga-g])([#b♯♭♮]*)(-?\d+)$/;

/** Whether to prefer sharps or flats when naming a note. */
export interface SpellingOptions {
  /** Prefer flats (D♭) over sharps (C♯). Defaults to sharps. */
  readonly flats?: boolean;
  /** Append the octave number, as in `C4`. Defaults to true. */
  readonly withOctave?: boolean;
}

/** Pitch class of a note, always in [0, 11]. */
export function pitchClassOf(note: MidiNote): PitchClass {
  return ((note % SEMITONES_PER_OCTAVE) + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE;
}

/** Octave of a note in scientific pitch notation, where MIDI 60 is C4. */
export function octaveOf(note: MidiNote): number {
  return Math.floor(note / SEMITONES_PER_OCTAVE) - 1;
}

/** Builds a note from a pitch class and an octave. Inverse of the two above. */
export function noteFrom(pitchClass: PitchClass, octave: number): MidiNote {
  return midiNote((octave + 1) * SEMITONES_PER_OCTAVE + pitchClass);
}

/** Renders a note name, e.g. `C#4` or — with `flats` — `Db4`. */
export function noteName(note: MidiNote, options: SpellingOptions = {}): string {
  const names = options.flats === true ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP;
  // Rounded because a bent or microtonal pitch still has to be displayed.
  const rounded = Math.round(note);
  const name = names[pitchClassOf(midiNote(rounded))] ?? '?';
  return options.withOctave === false ? name : `${name}${octaveOf(midiNote(rounded))}`;
}

/**
 * Parses a note name, returning `undefined` rather than throwing.
 *
 * Preferred over {@link parseNote} wherever the input comes from a user: an
 * unparseable entry in a text field is an everyday occurrence, not an error
 * condition.
 */
export function tryParseNote(name: string): MidiNote | undefined {
  const match = NOTE_NAME_PATTERN.exec(name.trim());
  if (!match) {
    return undefined;
  }

  const [, letter, accidentals = '', octaveText] = match;
  const natural = NATURAL_OFFSETS[(letter ?? '').toUpperCase()];
  const octave = Number.parseInt(octaveText ?? '', 10);
  if (natural === undefined || Number.isNaN(octave)) {
    return undefined;
  }

  let shift = 0;
  for (const character of accidentals) {
    const offset = ACCIDENTAL_OFFSETS[character];
    if (offset === undefined) {
      return undefined;
    }
    shift += offset;
  }

  const value = (octave + 1) * SEMITONES_PER_OCTAVE + natural + shift;
  // Out of MIDI range is a parse failure, not something to silently clamp:
  // clamping would turn "C99" into a valid but wrong note.
  if (value < 0 || value > 127) {
    return undefined;
  }
  return midiNote(value);
}

/** Parses a note name, throwing on invalid input. */
export function parseNote(name: string): MidiNote {
  const parsed = tryParseNote(name);
  if (parsed === undefined) {
    throw new SyntaxError(`Unrecognised note name: "${name}"`);
  }
  return parsed;
}

/** Shifts a note by a number of semitones, clamped to the MIDI range. */
export function transpose(note: MidiNote, semitones: number): MidiNote {
  return midiNote(note + semitones);
}

/** Shifts a note by whole octaves. */
export function transposeOctaves(note: MidiNote, octaves: number): MidiNote {
  return transpose(note, octaves * SEMITONES_PER_OCTAVE);
}

/** Whether two notes share a pitch class, ignoring octave. */
export function isEnharmonic(a: MidiNote, b: MidiNote): boolean {
  return pitchClassOf(a) === pitchClassOf(b);
}

/**
 * Moves `note` into `octave` while keeping its pitch class.
 *
 * Used by voicing code that needs a chord to sit in a particular register.
 */
export function toOctave(note: MidiNote, octave: number): MidiNote {
  return noteFrom(pitchClassOf(note), octave);
}

/** Signed semitone distance from `a` to `b`. */
export function semitonesBetween(a: MidiNote, b: MidiNote): number {
  return b - a;
}
