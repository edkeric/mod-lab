import { describe, expect, it } from 'vitest';

import { midiNote } from '@/core/units';
import {
  applyVoicing,
  buildChord,
  chordRegistry,
  defineChord,
  diatonicChord,
  DOMINANT_7,
  identifyChord,
  invert,
  MAJOR_TRIAD,
  MINOR_7,
} from '@/theory/chords';
import { noteName, parseNote } from '@/theory/pitch';
import { MAJOR, Scale } from '@/theory/scales';

const names = (notes: readonly number[]): string[] =>
  notes.map((note) => noteName(midiNote(note)));

const notes = (...spelled: string[]): number[] => spelled.map((name) => parseNote(name));

describe('defineChord validation', () => {
  it('requires at least two intervals starting on the root', () => {
    expect(() => defineChord({ id: 'x', name: 'X', symbol: 'x', intervals: [0] })).toThrow(
      RangeError,
    );
    expect(() => defineChord({ id: 'x', name: 'X', symbol: 'x', intervals: [3, 7] })).toThrow(
      RangeError,
    );
  });

  it('requires strictly ascending intervals', () => {
    expect(() => defineChord({ id: 'x', name: 'X', symbol: 'x', intervals: [0, 7, 7] })).toThrow(
      RangeError,
    );
  });

  it('permits intervals beyond an octave, unlike scales', () => {
    // A ninth is a real chord tone at 14 semitones, not a wrapped second.
    expect(
      defineChord({ id: 'x', name: 'X', symbol: 'x', intervals: [0, 4, 7, 14] }).intervals,
    ).toEqual([0, 4, 7, 14]);
  });
});

describe('buildChord', () => {
  it('builds triads and sevenths', () => {
    expect(names(buildChord(parseNote('C4'), MAJOR_TRIAD))).toEqual(['C4', 'E4', 'G4']);
    // Spelled with sharps because that is noteName's default, not because Eb is
    // the wrong name for the third of C minor.
    expect(names(buildChord(parseNote('C4'), 'minor'))).toEqual(['C4', 'D#4', 'G4']);
    expect(names(buildChord(parseNote('G3'), DOMINANT_7))).toEqual(['G3', 'B3', 'D4', 'F4']);
  });

  it('accepts a quality id as well as a definition', () => {
    expect(buildChord(parseNote('C4'), 'major7')).toEqual(notes('C4', 'E4', 'G4', 'B4'));
  });

  it('reports an unknown quality id with the available ones', () => {
    expect(() => buildChord(parseNote('C4'), 'sparkle')).toThrow(/Unknown chord quality/);
  });

  it('defaults to a major triad', () => {
    expect(names(buildChord(parseNote('F4')))).toEqual(['F4', 'A4', 'C5']);
  });

  it('inverts by rotating the lowest note up an octave', () => {
    expect(names(buildChord(parseNote('C4'), MAJOR_TRIAD, { inversion: 1 }))).toEqual([
      'E4',
      'G4',
      'C5',
    ]);
    expect(names(buildChord(parseNote('C4'), MAJOR_TRIAD, { inversion: 2 }))).toEqual([
      'G4',
      'C5',
      'E5',
    ]);
  });

  it('shifts whole octaves', () => {
    expect(names(buildChord(parseNote('C4'), MAJOR_TRIAD, { octaveShift: -1 }))).toEqual([
      'C3',
      'E3',
      'G3',
    ]);
  });

  it('clamps rather than wrapping at the top of the MIDI range', () => {
    // Wrapping would drop a voice into a wildly wrong octave; clamping merely
    // compresses the voicing.
    const built = buildChord(midiNote(125), MAJOR_TRIAD);
    expect(built.every((note) => note <= 127)).toBe(true);
  });
});

describe('inversions', () => {
  it('wraps oversized and negative inversion numbers', () => {
    const triad = notes('C4', 'E4', 'G4').map((n) => midiNote(n));
    // Inversion count wraps modulo the chord size, so a UI control can be driven
    // straight in without range checks: the third inversion of a triad is the
    // root position, in the same register rather than an octave up.
    expect(names(invert(triad, 3))).toEqual(['C4', 'E4', 'G4']);
    expect(names(invert(triad, 4))).toEqual(names(invert(triad, 1)));
    expect(names(invert(triad, -1))).toEqual(names(invert(triad, 2)));
  });

  it('sorts its input, so voicing order does not matter', () => {
    const scrambled = notes('G4', 'C4', 'E4').map((n) => midiNote(n));
    expect(names(invert(scrambled, 0))).toEqual(['C4', 'E4', 'G4']);
  });

  it('handles an empty chord', () => {
    expect(invert([], 2)).toEqual([]);
  });
});

describe('voicings', () => {
  const cMaj7 = notes('C4', 'E4', 'G4', 'B4').map((n) => midiNote(n));

  it('leaves a close voicing alone', () => {
    expect(names(applyVoicing(cMaj7, 'close'))).toEqual(['C4', 'E4', 'G4', 'B4']);
  });

  it('opens a voicing by lifting alternate notes', () => {
    expect(names(applyVoicing(cMaj7, 'open'))).toEqual(['C4', 'G4', 'E5', 'B5']);
  });

  it('drops the second note from the top by an octave', () => {
    expect(names(applyVoicing(cMaj7, 'drop2'))).toEqual(['G3', 'C4', 'E4', 'B4']);
  });

  it('leaves a two-note chord unchanged under drop2', () => {
    const power = notes('C4', 'G4').map((n) => midiNote(n));
    expect(names(applyVoicing(power, 'drop2'))).toEqual(['C4', 'G4']);
  });
});

describe('diatonicChord', () => {
  const cMajor = new Scale(0, MAJOR);

  it('derives the diatonic triads of the major scale', () => {
    // The familiar major/minor/minor/major/major/minor/diminished sequence falls
    // out of stacking scale thirds — none of it is tabulated.
    expect(names(diatonicChord(cMajor, 0))).toEqual(['C4', 'E4', 'G4']);
    expect(names(diatonicChord(cMajor, 1))).toEqual(['D4', 'F4', 'A4']);
    expect(names(diatonicChord(cMajor, 6))).toEqual(['B4', 'D5', 'F5']);
  });

  it('labels those triads with the expected qualities', () => {
    const qualities = [0, 1, 2, 3, 4, 5, 6].map(
      (degree) => identifyChord(diatonicChord(cMajor, degree).map((n) => midiNote(n)))?.quality.id,
    );
    expect(qualities).toEqual([
      'major',
      'minor',
      'minor',
      'major',
      'major',
      'minor',
      'diminished',
    ]);
  });

  it('extends to seventh chords via size', () => {
    expect(names(diatonicChord(cMajor, 0, { size: 4 }))).toEqual(['C4', 'E4', 'G4', 'B4']);
    expect(names(diatonicChord(cMajor, 4, { size: 4 }))).toEqual(['G4', 'B4', 'D5', 'F5']);
  });

  it('composes with inversion and voicing', () => {
    expect(names(diatonicChord(cMajor, 0, { size: 4, inversion: 1 }))).toEqual([
      'E4',
      'G4',
      'B4',
      'C5',
    ]);
  });

  it('rejects a nonsensical size', () => {
    expect(() => diatonicChord(cMajor, 0, { size: 1 })).toThrow(RangeError);
    expect(() => diatonicChord(cMajor, 0, { size: 2.5 })).toThrow(RangeError);
  });
});

describe('identifyChord', () => {
  it('names a root-position triad', () => {
    expect(identifyChord(notes('C4', 'E4', 'G4').map((n) => midiNote(n)))?.symbol).toBe('C');
    expect(identifyChord(notes('A3', 'C4', 'E4').map((n) => midiNote(n)))?.symbol).toBe('Am');
  });

  it('recognises inversions, reporting the true root', () => {
    // First inversion of C major: the bass is E, but the chord is still C.
    const identity = identifyChord(notes('E4', 'G4', 'C5').map((n) => midiNote(n)));
    expect(identity?.quality.id).toBe('major');
    expect(noteName(identity?.root ?? midiNote(0), { withOctave: false })).toBe('C');
  });

  it('is independent of octave spread', () => {
    const close = identifyChord(notes('C4', 'E4', 'G4').map((n) => midiNote(n)));
    const spread = identifyChord(notes('C2', 'E5', 'G7').map((n) => midiNote(n)));
    expect(spread?.quality.id).toBe(close?.quality.id);
  });

  it('names seventh chords', () => {
    expect(identifyChord(notes('G3', 'B3', 'D4', 'F4').map((n) => midiNote(n)))?.symbol).toBe('G7');
    expect(identifyChord(notes('D4', 'F4', 'A4', 'C5').map((n) => midiNote(n)))?.symbol).toBe('Dm7');
  });

  it('returns undefined for note sets that are not chords', () => {
    expect(identifyChord(notes('C4', 'C#4', 'D4').map((n) => midiNote(n)))).toBeUndefined();
    expect(identifyChord([midiNote(60)])).toBeUndefined();
    expect(identifyChord([])).toBeUndefined();
  });

  it('resolves an enharmonically ambiguous set from the lowest note up', () => {
    // C-E-G-A is both C6 and Am7. Preferring the lowest viable root is the
    // convention: the bass note usually is the root a listener hears.
    expect(identifyChord(notes('C4', 'E4', 'G4', 'A4').map((n) => midiNote(n)))?.symbol).toBe('C6');
    expect(identifyChord(notes('A3', 'C4', 'E4', 'G4').map((n) => midiNote(n)))?.symbol).toBe('Am7');
  });
});

describe('chordRegistry', () => {
  it('ships the common qualities', () => {
    for (const id of ['major', 'minor', 'dominant7', 'major7', 'diminished7', 'sus4']) {
      expect(chordRegistry.has(id)).toBe(true);
    }
  });

  it('supports registering a custom quality at runtime', () => {
    const quartal = defineChord({
      id: 'test:quartal',
      name: 'Quartal',
      symbol: 'q',
      intervals: [0, 5, 10],
    });
    chordRegistry.register(quartal);

    expect(names(buildChord(parseNote('C4'), 'test:quartal'))).toEqual(['C4', 'F4', 'A#4']);
    expect(identifyChord(notes('C4', 'F4', 'Bb4').map((n) => midiNote(n)))?.quality.id).toBe(
      'test:quartal',
    );

    chordRegistry.unregister(quartal.id);
  });

  it('exposes minor seventh under a stable id', () => {
    expect(chordRegistry.require('minor7')).toBe(MINOR_7);
  });
});
