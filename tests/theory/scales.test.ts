import { describe, expect, it } from 'vitest';

import { midiNote } from '@/core/units';
import { noteName, parseNote } from '@/theory/pitch';
import {
  AEOLIAN,
  CHROMATIC,
  defineScale,
  HARMONIC_MINOR,
  MAJOR,
  MINOR_PENTATONIC,
  Scale,
  scaleRegistry,
} from '@/theory/scales';

/** Renders notes as names, so failures read musically instead of numerically. */
const names = (notes: readonly number[]): string[] =>
  notes.map((note) => noteName(midiNote(note)));

describe('defineScale validation', () => {
  it('accepts a well-formed pattern', () => {
    expect(defineScale({ id: 'test', name: 'Test', intervals: [0, 4, 7] }).intervals).toEqual([
      0, 4, 7,
    ]);
  });

  it('requires the pattern to start on the root', () => {
    expect(() => defineScale({ id: 'bad', name: 'Bad', intervals: [2, 4] })).toThrow(RangeError);
  });

  it('requires strictly ascending intervals', () => {
    expect(() => defineScale({ id: 'bad', name: 'Bad', intervals: [0, 4, 4] })).toThrow(RangeError);
    expect(() => defineScale({ id: 'bad', name: 'Bad', intervals: [0, 7, 4] })).toThrow(RangeError);
  });

  it('rejects intervals of an octave or more', () => {
    expect(() => defineScale({ id: 'bad', name: 'Bad', intervals: [0, 12] })).toThrow(RangeError);
  });

  it('rejects an empty pattern', () => {
    expect(() => defineScale({ id: 'bad', name: 'Bad', intervals: [] })).toThrow(RangeError);
  });

  it('freezes the result so shared definitions cannot be mutated', () => {
    const scale = defineScale({ id: 'frozen', name: 'Frozen', intervals: [0, 5] });
    expect(Object.isFrozen(scale)).toBe(true);
    expect(Object.isFrozen(scale.intervals)).toBe(true);
  });
});

describe('Scale', () => {
  it('spells C major', () => {
    const cMajor = new Scale(0, MAJOR);
    expect(names(cMajor.notesInOctave(4))).toEqual(['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4']);
  });

  it('spells scales built from a name', () => {
    expect(names(Scale.from('F#', 'dorian').notesInOctave(4))).toEqual([
      'F#4',
      'G#4',
      'A4',
      'B4',
      'C#5',
      'D#5',
      'E5',
    ]);
    expect(names(Scale.from('A', 'aeolian').notesInOctave(3))).toEqual([
      'A3',
      'B3',
      'C4',
      'D4',
      'E4',
      'F4',
      'G4',
    ]);
  });

  it('accepts a root given with an octave, which it ignores', () => {
    expect(Scale.from('D3', 'major').root).toBe(Scale.from('D', 'major').root);
  });

  it('rejects an unparseable root or unknown scale id', () => {
    expect(() => Scale.from('nonsense', 'major')).toThrow(SyntaxError);
    expect(() => Scale.from('C', 'klingon')).toThrow(/Unknown scale/);
  });

  describe('degrees', () => {
    const cMajor = new Scale(0, MAJOR);

    it('resolves degrees within an octave', () => {
      expect(cMajor.degreeToNote(0, 4)).toBe(parseNote('C4'));
      expect(cMajor.degreeToNote(4, 4)).toBe(parseNote('G4'));
      expect(cMajor.degreeToNote(6, 4)).toBe(parseNote('B4'));
    });

    it('extends past the octave without the caller doing octave maths', () => {
      expect(cMajor.degreeToNote(7, 4)).toBe(parseNote('C5'));
      expect(cMajor.degreeToNote(9, 4)).toBe(parseNote('E5'));
      expect(cMajor.degreeToNote(14, 4)).toBe(parseNote('C6'));
    });

    it('extends below the root for negative degrees', () => {
      expect(cMajor.degreeToNote(-1, 4)).toBe(parseNote('B3'));
      expect(cMajor.degreeToNote(-7, 4)).toBe(parseNote('C3'));
    });

    it('maps notes back to degrees, or reports a foreign note', () => {
      expect(cMajor.degreeOf(parseNote('C4'))).toBe(0);
      expect(cMajor.degreeOf(parseNote('G5'))).toBe(4);
      expect(cMajor.degreeOf(parseNote('C#4'))).toBeUndefined();
    });

    it('round-trips degrees through notes for every built-in scale', () => {
      for (const definition of scaleRegistry.all()) {
        const scale = new Scale(3, definition);
        for (let degree = 0; degree < scale.length; degree += 1) {
          expect(scale.degreeOf(scale.degreeToNote(degree, 4))).toBe(degree);
        }
      }
    });
  });

  describe('membership and snapping', () => {
    const cMajor = new Scale(0, MAJOR);

    it('tests membership independently of octave', () => {
      expect(cMajor.contains(parseNote('E1'))).toBe(true);
      expect(cMajor.contains(parseNote('E7'))).toBe(true);
      expect(cMajor.contains(parseNote('Eb4'))).toBe(false);
    });

    it('leaves notes already in the scale untouched', () => {
      expect(cMajor.snap(parseNote('G4'))).toBe(parseNote('G4'));
    });

    it('breaks a tie upward when snapping to the nearest', () => {
      // C#4 sits exactly between C4 and D4; the convention is to round up.
      expect(cMajor.snap(parseNote('C#4'))).toBe(parseNote('D4'));
    });

    it('honours a forced direction', () => {
      expect(cMajor.snap(parseNote('C#4'), 'down')).toBe(parseNote('C4'));
      expect(cMajor.snap(parseNote('C#4'), 'up')).toBe(parseNote('D4'));
      expect(cMajor.snap(parseNote('F#4'), 'down')).toBe(parseNote('F4'));
    });

    it('finds a distant target in a sparse scale', () => {
      const cMinorPentatonic = new Scale(0, MINOR_PENTATONIC);
      // C minor pentatonic is C Eb F G Bb; D must travel to Eb.
      expect(cMinorPentatonic.snap(parseNote('D4'))).toBe(parseNote('Eb4'));
    });

    it('is a no-op for the chromatic scale', () => {
      const chromatic = new Scale(0, CHROMATIC);
      for (let value = 0; value <= 127; value += 1) {
        expect(chromatic.snap(midiNote(value))).toBe(value);
      }
    });
  });

  describe('ranges', () => {
    it('lists notes across an inclusive range', () => {
      const cMajor = new Scale(0, MAJOR);
      expect(names(cMajor.notesInRange(parseNote('C4'), parseNote('C5')))).toEqual([
        'C4',
        'D4',
        'E4',
        'F4',
        'G4',
        'A4',
        'B4',
        'C5',
      ]);
    });

    it('returns nothing for an inverted range', () => {
      const cMajor = new Scale(0, MAJOR);
      expect(cMajor.notesInRange(parseNote('C5'), parseNote('C4'))).toEqual([]);
    });
  });

  describe('immutable derivation', () => {
    it('transposes without mutating the original', () => {
      const cMajor = new Scale(0, MAJOR);
      const dMajor = cMajor.transposed(2);

      expect(dMajor.root).toBe(2);
      expect(cMajor.root).toBe(0);
      expect(names(dMajor.notesInOctave(4))).toEqual([
        'D4',
        'E4',
        'F#4',
        'G4',
        'A4',
        'B4',
        'C#5',
      ]);
    });

    it('wraps transposition around the octave', () => {
      expect(new Scale(10, MAJOR).transposed(5).root).toBe(3);
      expect(new Scale(2, MAJOR).transposed(-5).root).toBe(9);
    });

    it('swaps the pattern while keeping the root', () => {
      const aMinor = new Scale(9, AEOLIAN);
      const aHarmonicMinor = aMinor.withDefinition(HARMONIC_MINOR);

      expect(aHarmonicMinor.root).toBe(9);
      // The harmonic minor's raised seventh is the only difference.
      expect(names(aHarmonicMinor.notesInOctave(3))).toEqual([
        'A3',
        'B3',
        'C4',
        'D4',
        'E4',
        'F4',
        'G#4',
      ]);
    });
  });
});

describe('scaleRegistry', () => {
  it('ships the common modes and scales', () => {
    for (const id of ['major', 'aeolian', 'dorian', 'blues', 'chromatic']) {
      expect(scaleRegistry.has(id)).toBe(true);
    }
  });

  it('supports registering a custom scale at runtime', () => {
    const custom = defineScale({
      id: 'test:japanese-insen',
      name: 'Insen',
      intervals: [0, 1, 5, 7, 10],
    });
    scaleRegistry.register(custom);

    expect(names(Scale.from('D', 'test:japanese-insen').notesInOctave(4))).toEqual([
      'D4',
      'D#4',
      'G4',
      'A4',
      'C5',
    ]);

    scaleRegistry.unregister(custom.id);
    expect(scaleRegistry.has(custom.id)).toBe(false);
  });

  it('refuses to silently overwrite an existing id', () => {
    expect(() => scaleRegistry.register(MAJOR)).toThrow(/already registered/);
    expect(() => scaleRegistry.register(MAJOR, { replace: true })).not.toThrow();
  });
});
