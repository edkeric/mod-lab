/**
 * Chords: interval patterns, voicings and recognition.
 *
 * Structurally identical to {@link ScaleDefinition} — a chord quality is also
 * just a name plus semitone offsets — but chords are allowed intervals beyond an
 * octave, because a ninth is genuinely a different chord from an added second.
 *
 * Voicing is kept separate from chord *identity*. `Cmaj7` is one thing; whether
 * you play it closed in root position or spread across two octaves is a
 * presentation choice. Conflating the two is why chord code so often ends up
 * unable to express a simple inversion.
 */

import { midiNote, Registry, type MidiNote, type Registrable } from '@/core';

import { noteName, pitchClassOf, SEMITONES_PER_OCTAVE } from './pitch';
import type { Scale } from './scales';

/**
 * A named chord quality.
 *
 * `intervals` are semitone offsets from the root, ascending from 0, and may
 * exceed an octave (a major ninth reaches 14).
 */
export interface ChordQuality extends Registrable {
  readonly id: string;
  readonly name: string;
  /** Lead-sheet suffix, e.g. `m7` — appended to a root name for display. */
  readonly symbol: string;
  readonly intervals: readonly number[];
}

/** Validates and freezes a chord quality. */
export function defineChord(quality: ChordQuality): ChordQuality {
  const { id, intervals } = quality;

  if (intervals.length < 2) {
    throw new RangeError(`Chord "${id}" needs at least two intervals`);
  }
  if (intervals[0] !== 0) {
    throw new RangeError(`Chord "${id}" must start on the root (interval 0)`);
  }
  for (let i = 1; i < intervals.length; i += 1) {
    if ((intervals[i] ?? -1) <= (intervals[i - 1] ?? -1)) {
      throw new RangeError(`Chord "${id}" intervals must be strictly ascending`);
    }
  }

  return Object.freeze({ ...quality, intervals: Object.freeze([...intervals]) });
}

/* -------------------------------------------------------------------------- */
/* Built-in chord qualities                                                   */
/* -------------------------------------------------------------------------- */

export const POWER = defineChord({ id: 'power', name: 'Power Chord', symbol: '5', intervals: [0, 7] });
export const MAJOR_TRIAD = defineChord({ id: 'major', name: 'Major', symbol: '', intervals: [0, 4, 7] });
export const MINOR_TRIAD = defineChord({ id: 'minor', name: 'Minor', symbol: 'm', intervals: [0, 3, 7] });
export const DIMINISHED = defineChord({ id: 'diminished', name: 'Diminished', symbol: 'dim', intervals: [0, 3, 6] });
export const AUGMENTED = defineChord({ id: 'augmented', name: 'Augmented', symbol: 'aug', intervals: [0, 4, 8] });
export const SUS2 = defineChord({ id: 'sus2', name: 'Suspended 2nd', symbol: 'sus2', intervals: [0, 2, 7] });
export const SUS4 = defineChord({ id: 'sus4', name: 'Suspended 4th', symbol: 'sus4', intervals: [0, 5, 7] });
export const MAJOR_6 = defineChord({ id: 'major6', name: 'Major 6th', symbol: '6', intervals: [0, 4, 7, 9] });
export const MINOR_6 = defineChord({ id: 'minor6', name: 'Minor 6th', symbol: 'm6', intervals: [0, 3, 7, 9] });
export const MAJOR_7 = defineChord({ id: 'major7', name: 'Major 7th', symbol: 'maj7', intervals: [0, 4, 7, 11] });
export const MINOR_7 = defineChord({ id: 'minor7', name: 'Minor 7th', symbol: 'm7', intervals: [0, 3, 7, 10] });
export const DOMINANT_7 = defineChord({ id: 'dominant7', name: 'Dominant 7th', symbol: '7', intervals: [0, 4, 7, 10] });
export const MINOR_MAJOR_7 = defineChord({ id: 'minorMajor7', name: 'Minor-Major 7th', symbol: 'mMaj7', intervals: [0, 3, 7, 11] });
export const HALF_DIMINISHED_7 = defineChord({ id: 'halfDiminished7', name: 'Half-Diminished 7th', symbol: 'm7b5', intervals: [0, 3, 6, 10] });
export const DIMINISHED_7 = defineChord({ id: 'diminished7', name: 'Diminished 7th', symbol: 'dim7', intervals: [0, 3, 6, 9] });
export const ADD_9 = defineChord({ id: 'add9', name: 'Added 9th', symbol: 'add9', intervals: [0, 4, 7, 14] });
export const MAJOR_9 = defineChord({ id: 'major9', name: 'Major 9th', symbol: 'maj9', intervals: [0, 4, 7, 11, 14] });
export const MINOR_9 = defineChord({ id: 'minor9', name: 'Minor 9th', symbol: 'm9', intervals: [0, 3, 7, 10, 14] });
export const DOMINANT_9 = defineChord({ id: 'dominant9', name: 'Dominant 9th', symbol: '9', intervals: [0, 4, 7, 10, 14] });

/** The chord qualities available by default. Extend at runtime via `register`. */
export const chordRegistry = new Registry<ChordQuality>('chord quality', [
  POWER,
  MAJOR_TRIAD,
  MINOR_TRIAD,
  DIMINISHED,
  AUGMENTED,
  SUS2,
  SUS4,
  MAJOR_6,
  MINOR_6,
  MAJOR_7,
  MINOR_7,
  DOMINANT_7,
  MINOR_MAJOR_7,
  HALF_DIMINISHED_7,
  DIMINISHED_7,
  ADD_9,
  MAJOR_9,
  MINOR_9,
  DOMINANT_9,
]);

/**
 * How to arrange a chord's notes once its identity is fixed.
 *
 * - `close` stacks them as written.
 * - `open` lifts every other note by an octave, thinning the middle so the chord
 *   sits behind a melody instead of fighting it.
 * - `drop2` lowers the second note from the top by an octave — the standard
 *   guitar/keyboard voicing that widens a seventh chord without changing it.
 */
export type Voicing = 'close' | 'open' | 'drop2';

export interface ChordOptions {
  /** Rotations of the chord: 1 puts the third at the bottom, and so on. */
  readonly inversion?: number;
  readonly voicing?: Voicing;
  /** Whole-octave transposition applied after voicing. */
  readonly octaveShift?: number;
}

/** A chord quality, or the id of a registered one. */
export type ChordQualityRef = ChordQuality | string;

function resolveQuality(quality: ChordQualityRef): ChordQuality {
  return typeof quality === 'string' ? chordRegistry.require(quality) : quality;
}

/**
 * Rotates a chord upward `inversion` times.
 *
 * Each rotation takes the lowest note up an octave, which is exactly what an
 * inversion is. Negative and oversized values wrap, so callers can drive this
 * straight from a UI control without range checks.
 */
export function invert(notes: readonly MidiNote[], inversion: number): MidiNote[] {
  if (notes.length === 0) {
    return [];
  }
  const sorted = [...notes].sort((a, b) => a - b);
  const rotations = ((inversion % sorted.length) + sorted.length) % sorted.length;

  for (let i = 0; i < rotations; i += 1) {
    const lowest = sorted.shift();
    if (lowest === undefined) {
      break;
    }
    sorted.push(midiNote(lowest + SEMITONES_PER_OCTAVE));
  }
  return sorted;
}

/** Applies a {@link Voicing} to an ascending list of notes. */
export function applyVoicing(notes: readonly MidiNote[], voicing: Voicing): MidiNote[] {
  const sorted = [...notes].sort((a, b) => a - b);

  switch (voicing) {
    case 'close':
      return sorted;

    case 'open':
      return sorted
        .map((note, index) =>
          index % 2 === 1 ? midiNote(note + SEMITONES_PER_OCTAVE) : note,
        )
        .sort((a, b) => a - b);

    case 'drop2': {
      if (sorted.length < 3) {
        return sorted;
      }
      const index = sorted.length - 2;
      const dropped = sorted[index];
      if (dropped === undefined) {
        return sorted;
      }
      const rest = sorted.filter((_, i) => i !== index);
      return [midiNote(dropped - SEMITONES_PER_OCTAVE), ...rest].sort((a, b) => a - b);
    }
  }
}

/**
 * Builds the notes of a chord.
 *
 * Note that MIDI clamping applies: a chord voiced near the top of the range may
 * have notes collapse onto 127. That is a deliberate trade — silently wrapping to
 * a low octave would sound far worse than a slightly compressed voicing.
 */
export function buildChord(
  root: MidiNote,
  quality: ChordQualityRef = MAJOR_TRIAD,
  options: ChordOptions = {},
): MidiNote[] {
  const resolved = resolveQuality(quality);
  const shift = (options.octaveShift ?? 0) * SEMITONES_PER_OCTAVE;

  let notes = resolved.intervals.map((interval) => midiNote(root + interval));

  if (options.inversion !== undefined && options.inversion !== 0) {
    notes = invert(notes, options.inversion);
  }
  if (options.voicing !== undefined && options.voicing !== 'close') {
    notes = applyVoicing(notes, options.voicing);
  }
  if (shift !== 0) {
    notes = notes.map((note) => midiNote(note + shift));
  }

  return notes;
}

/**
 * Builds the chord that sits on a scale degree, by stacking scale thirds.
 *
 * This is how a diatonic progression is generated: degree 0 of the major scale
 * yields a major triad, degree 1 a minor triad, degree 6 a diminished one — all
 * of it falling out of the scale rather than being tabulated.
 */
export function diatonicChord(
  scale: Scale,
  degree: number,
  options: { readonly size?: number; readonly octave?: number } & ChordOptions = {},
): MidiNote[] {
  const size = options.size ?? 3;
  if (!Number.isInteger(size) || size < 2) {
    throw new RangeError(`Chord size must be an integer of at least 2, received ${size}`);
  }

  // Stacked thirds means every second scale degree.
  const notes = Array.from({ length: size }, (_, i) =>
    scale.degreeToNote(degree + i * 2, options.octave ?? 4),
  );

  let voiced = notes;
  if (options.inversion !== undefined && options.inversion !== 0) {
    voiced = invert(voiced, options.inversion);
  }
  if (options.voicing !== undefined && options.voicing !== 'close') {
    voiced = applyVoicing(voiced, options.voicing);
  }
  return voiced;
}

/** A recognised chord: which quality, on which root, in which inversion. */
export interface ChordIdentity {
  readonly root: MidiNote;
  readonly quality: ChordQuality;
  /** Rendered lead-sheet name, e.g. `F#m7`. */
  readonly symbol: string;
}

/**
 * Identifies a set of notes as a registered chord quality, if one matches.
 *
 * Every note is tried as a candidate root, so inversions are recognised — a
 * G/B still comes back as G major. Comparison is by pitch class, making the
 * result octave- and voicing-independent, which is what allows the same routine
 * to label a close triad and a two-octave spread identically.
 *
 * Returns `undefined` when nothing matches, which is a normal outcome: plenty of
 * note collections simply are not chords.
 */
export function identifyChord(notes: readonly MidiNote[]): ChordIdentity | undefined {
  if (notes.length < 2) {
    return undefined;
  }

  const sorted = [...notes].sort((a, b) => a - b);
  const presentClasses = new Set(sorted.map((note) => pitchClassOf(note)));

  for (const candidateRoot of sorted) {
    const rootClass = pitchClassOf(candidateRoot);

    for (const quality of chordRegistry.all()) {
      const expected = new Set(
        quality.intervals.map((interval) => (rootClass + interval) % SEMITONES_PER_OCTAVE),
      );
      if (expected.size !== presentClasses.size) {
        continue;
      }
      let matches = true;
      for (const pitchClass of expected) {
        if (!presentClasses.has(pitchClass)) {
          matches = false;
          break;
        }
      }
      if (matches) {
        return {
          root: candidateRoot,
          quality,
          symbol: `${noteName(candidateRoot, { withOctave: false })}${quality.symbol}`,
        };
      }
    }
  }

  return undefined;
}
