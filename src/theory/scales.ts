/**
 * Scales, as data rather than code.
 *
 * A scale is nothing more than a root pitch class plus a list of semitone
 * offsets, so every scale in existence fits the same shape and none of them
 * needs bespoke logic. The built-ins below are *registered* into
 * {@link scaleRegistry}; an application (or a user, at runtime) can register a
 * maqam, a gamelan tuning or something invented on the spot and every consumer —
 * the scale picker, the quantiser, the generative melody source — handles it
 * without modification.
 */

import { midiNote, Registry, type MidiNote, type Registrable } from '@/core';

import {
  noteFrom,
  pitchClassOf,
  SEMITONES_PER_OCTAVE,
  tryParseNote,
  type PitchClass,
} from './pitch';

/**
 * A named interval pattern.
 *
 * `intervals` are semitone offsets from the root, ascending, starting at 0 and
 * all below an octave. Validated on construction by {@link defineScale}, because
 * a malformed pattern produces confusing musical results rather than an obvious
 * crash.
 */
export interface ScaleDefinition extends Registrable {
  readonly id: string;
  readonly name: string;
  readonly intervals: readonly number[];
}

/**
 * Validates and freezes a scale definition.
 *
 * Every built-in goes through here, so a typo in a hand-written interval list is
 * caught at module load rather than surfacing as an out-of-tune melody later.
 */
export function defineScale(definition: ScaleDefinition): ScaleDefinition {
  const { id, intervals } = definition;

  if (intervals.length === 0) {
    throw new RangeError(`Scale "${id}" must have at least one interval`);
  }
  if (intervals[0] !== 0) {
    throw new RangeError(`Scale "${id}" must start on the root (interval 0)`);
  }
  for (let i = 0; i < intervals.length; i += 1) {
    const interval = intervals[i] ?? -1;
    if (!Number.isInteger(interval) || interval < 0 || interval >= SEMITONES_PER_OCTAVE) {
      throw new RangeError(
        `Scale "${id}" has interval ${interval} outside the range [0, ${SEMITONES_PER_OCTAVE})`,
      );
    }
    if (i > 0 && interval <= (intervals[i - 1] ?? -1)) {
      throw new RangeError(`Scale "${id}" intervals must be strictly ascending`);
    }
  }

  return Object.freeze({ ...definition, intervals: Object.freeze([...intervals]) });
}

/* -------------------------------------------------------------------------- */
/* Built-in scale definitions                                                 */
/* -------------------------------------------------------------------------- */

export const MAJOR = defineScale({ id: 'major', name: 'Major (Ionian)', intervals: [0, 2, 4, 5, 7, 9, 11] });
export const DORIAN = defineScale({ id: 'dorian', name: 'Dorian', intervals: [0, 2, 3, 5, 7, 9, 10] });
export const PHRYGIAN = defineScale({ id: 'phrygian', name: 'Phrygian', intervals: [0, 1, 3, 5, 7, 8, 10] });
export const LYDIAN = defineScale({ id: 'lydian', name: 'Lydian', intervals: [0, 2, 4, 6, 7, 9, 11] });
export const MIXOLYDIAN = defineScale({ id: 'mixolydian', name: 'Mixolydian', intervals: [0, 2, 4, 5, 7, 9, 10] });
export const AEOLIAN = defineScale({ id: 'aeolian', name: 'Natural Minor (Aeolian)', intervals: [0, 2, 3, 5, 7, 8, 10] });
export const LOCRIAN = defineScale({ id: 'locrian', name: 'Locrian', intervals: [0, 1, 3, 5, 6, 8, 10] });
export const HARMONIC_MINOR = defineScale({ id: 'harmonicMinor', name: 'Harmonic Minor', intervals: [0, 2, 3, 5, 7, 8, 11] });
export const MELODIC_MINOR = defineScale({ id: 'melodicMinor', name: 'Melodic Minor', intervals: [0, 2, 3, 5, 7, 9, 11] });
export const MAJOR_PENTATONIC = defineScale({ id: 'majorPentatonic', name: 'Major Pentatonic', intervals: [0, 2, 4, 7, 9] });
export const MINOR_PENTATONIC = defineScale({ id: 'minorPentatonic', name: 'Minor Pentatonic', intervals: [0, 3, 5, 7, 10] });
export const BLUES = defineScale({ id: 'blues', name: 'Blues', intervals: [0, 3, 5, 6, 7, 10] });
export const WHOLE_TONE = defineScale({ id: 'wholeTone', name: 'Whole Tone', intervals: [0, 2, 4, 6, 8, 10] });
export const HUNGARIAN_MINOR = defineScale({ id: 'hungarianMinor', name: 'Hungarian Minor', intervals: [0, 2, 3, 6, 7, 8, 11] });
export const CHROMATIC = defineScale({
  id: 'chromatic',
  name: 'Chromatic',
  intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
});

/** The scales available by default. Extend at runtime via `register`. */
export const scaleRegistry = new Registry<ScaleDefinition>('scale', [
  MAJOR,
  DORIAN,
  PHRYGIAN,
  LYDIAN,
  MIXOLYDIAN,
  AEOLIAN,
  LOCRIAN,
  HARMONIC_MINOR,
  MELODIC_MINOR,
  MAJOR_PENTATONIC,
  MINOR_PENTATONIC,
  BLUES,
  WHOLE_TONE,
  HUNGARIAN_MINOR,
  CHROMATIC,
]);

/** Which way {@link Scale.snap} should resolve a note that is off the scale. */
export type SnapDirection = 'nearest' | 'up' | 'down';

/**
 * A scale rooted on a concrete pitch class.
 *
 * Immutable: {@link transposed} and {@link withDefinition} return new instances
 * rather than mutating, so a scale can be shared freely between the sequencer,
 * the generative sources and the UI without defensive copying.
 */
export class Scale {
  readonly root: PitchClass;
  readonly definition: ScaleDefinition;

  /** Pitch classes contained in the scale, for O(1) membership tests. */
  readonly #pitchClasses: ReadonlySet<PitchClass>;

  constructor(root: PitchClass, definition: ScaleDefinition = MAJOR) {
    this.root = ((root % SEMITONES_PER_OCTAVE) + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE;
    this.definition = definition;
    this.#pitchClasses = new Set(
      definition.intervals.map((i) => (this.root + i) % SEMITONES_PER_OCTAVE),
    );
  }

  /**
   * Builds a scale from a note name and a registered scale id, e.g.
   * `Scale.from('F#', 'dorian')`.
   *
   * The name may carry an octave (`F#3`) — it is ignored, since a scale is
   * defined by pitch class alone.
   */
  static from(rootName: string, scaleId = 'major'): Scale {
    const parsed = tryParseNote(rootName) ?? tryParseNote(`${rootName}4`);
    if (parsed === undefined) {
      throw new SyntaxError(`Unrecognised scale root: "${rootName}"`);
    }
    return new Scale(pitchClassOf(parsed), scaleRegistry.require(scaleId));
  }

  /** Number of notes per octave in this scale. */
  get length(): number {
    return this.definition.intervals.length;
  }

  get name(): string {
    return this.definition.name;
  }

  /** Whether `note` belongs to the scale, ignoring octave. */
  contains(note: MidiNote): boolean {
    return this.#pitchClasses.has(pitchClassOf(note));
  }

  /**
   * Resolves a scale degree to a concrete note.
   *
   * `degree` is zero-based and unbounded: in a seven-note scale degree 7 is the
   * root an octave up and degree -1 is the seventh below. Unbounded degrees are
   * what let a melody generator walk freely without octave bookkeeping at every
   * call site.
   */
  degreeToNote(degree: number, octave = 4): MidiNote {
    const size = this.length;
    const octaveShift = Math.floor(degree / size);
    const index = degree - octaveShift * size;
    const interval = this.definition.intervals[index] ?? 0;
    return midiNote(
      noteFrom(this.root, octave) + interval + octaveShift * SEMITONES_PER_OCTAVE,
    );
  }

  /** Zero-based degree of `note` within the scale, or `undefined` if foreign. */
  degreeOf(note: MidiNote): number | undefined {
    const offset =
      (pitchClassOf(note) - this.root + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE;
    const index = this.definition.intervals.indexOf(offset);
    return index === -1 ? undefined : index;
  }

  /**
   * Moves a foreign note onto the scale.
   *
   * `nearest` prefers the smaller move and breaks ties upward — the convention
   * every DAW's quantiser uses, because rounding a blue note down tends to sound
   * more wrong than rounding it up.
   */
  snap(note: MidiNote, direction: SnapDirection = 'nearest'): MidiNote {
    if (this.contains(note)) {
      return note;
    }

    for (let distance = 1; distance <= SEMITONES_PER_OCTAVE; distance += 1) {
      const up = midiNote(note + distance);
      const down = midiNote(note - distance);

      if (direction !== 'down' && this.contains(up)) {
        return up;
      }
      if (direction !== 'up' && this.contains(down)) {
        return down;
      }
    }

    /* istanbul ignore next -- unreachable: every scale contains at least one
       pitch class, so a match is found within an octave. */
    return note;
  }

  /** Ascending scale notes within the inclusive MIDI range [`low`, `high`]. */
  notesInRange(low: MidiNote, high: MidiNote): MidiNote[] {
    const notes: MidiNote[] = [];
    for (let value = Math.ceil(low); value <= high; value += 1) {
      const note = midiNote(value);
      if (this.contains(note)) {
        notes.push(note);
      }
    }
    return notes;
  }

  /** One octave of the scale starting at its root in `octave`. */
  notesInOctave(octave = 4): MidiNote[] {
    return this.definition.intervals.map((_, degree) => this.degreeToNote(degree, octave));
  }

  /** A new scale with the same pattern, root shifted by `semitones`. */
  transposed(semitones: number): Scale {
    return new Scale(this.root + semitones, this.definition);
  }

  /** A new scale on the same root with a different interval pattern. */
  withDefinition(definition: ScaleDefinition): Scale {
    return new Scale(this.root, definition);
  }
}
