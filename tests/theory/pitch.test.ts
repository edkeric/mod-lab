import { describe, expect, it } from 'vitest';

import { midiNote } from '@/core/units';
import {
  isEnharmonic,
  MIDDLE_C,
  noteFrom,
  noteName,
  octaveOf,
  parseNote,
  pitchClassOf,
  semitonesBetween,
  toOctave,
  transpose,
  transposeOctaves,
  tryParseNote,
} from '@/theory/pitch';

describe('octave convention', () => {
  it('places middle C at MIDI 60 as C4', () => {
    expect(MIDDLE_C).toBe(60);
    expect(octaveOf(midiNote(60))).toBe(4);
    expect(noteName(midiNote(60))).toBe('C4');
  });

  it('handles the negative octave at the bottom of the MIDI range', () => {
    expect(octaveOf(midiNote(0))).toBe(-1);
    expect(noteName(midiNote(0))).toBe('C-1');
  });

  it('round-trips pitch class and octave', () => {
    for (const value of [0, 13, 60, 69, 100, 127]) {
      const note = midiNote(value);
      expect(noteFrom(pitchClassOf(note), octaveOf(note))).toBe(note);
    }
  });
});

describe('note naming', () => {
  it('prefers sharps by default and flats on request', () => {
    expect(noteName(midiNote(61))).toBe('C#4');
    expect(noteName(midiNote(61), { flats: true })).toBe('Db4');
  });

  it('can omit the octave, for chord symbols', () => {
    expect(noteName(midiNote(66), { withOctave: false })).toBe('F#');
  });

  it('names a fractional (bent) pitch by rounding', () => {
    expect(noteName(midiNote(60.4))).toBe('C4');
    expect(noteName(midiNote(60.6))).toBe('C#4');
  });
});

describe('note parsing', () => {
  it('parses plain names', () => {
    expect(parseNote('C4')).toBe(60);
    expect(parseNote('A4')).toBe(69);
    expect(parseNote('G9')).toBe(127);
  });

  it('accepts sharps and flats, ASCII or typographic', () => {
    expect(parseNote('C#4')).toBe(61);
    expect(parseNote('Db4')).toBe(61);
    expect(parseNote('C♯4')).toBe(61);
    expect(parseNote('D♭4')).toBe(61);
  });

  it('accepts double accidentals, which occur in real scores', () => {
    expect(parseNote('C##4')).toBe(62);
    expect(parseNote('Dbb4')).toBe(60);
  });

  it('accepts lowercase letters and surrounding whitespace', () => {
    expect(parseNote('  c4 ')).toBe(60);
    expect(parseNote('f#3')).toBe(54);
  });

  it('parses the negative octave', () => {
    expect(parseNote('C-1')).toBe(0);
  });

  it('round-trips every note in the MIDI range', () => {
    for (let value = 0; value <= 127; value += 1) {
      const note = midiNote(value);
      expect(parseNote(noteName(note))).toBe(note);
      expect(parseNote(noteName(note, { flats: true }))).toBe(note);
    }
  });

  it('rejects malformed input without throwing, via tryParseNote', () => {
    for (const input of ['', 'H4', 'C', '4C', 'C#', 'Cx4', 'C4.5']) {
      expect(tryParseNote(input)).toBeUndefined();
    }
  });

  it('treats a note outside the MIDI range as a parse failure, not a clamp', () => {
    // Clamping would turn "C99" into a valid but wrong note — worse than an error.
    expect(tryParseNote('C99')).toBeUndefined();
    expect(tryParseNote('C-2')).toBeUndefined();
  });

  it('throws from parseNote for programmer-supplied names', () => {
    expect(() => parseNote('nonsense')).toThrow(SyntaxError);
  });
});

describe('transposition', () => {
  it('shifts by semitones and octaves', () => {
    expect(transpose(midiNote(60), 7)).toBe(67);
    expect(transpose(midiNote(60), -12)).toBe(48);
    expect(transposeOctaves(midiNote(60), 2)).toBe(84);
  });

  it('clamps at the edges of the MIDI range', () => {
    expect(transpose(midiNote(120), 24)).toBe(127);
    expect(transpose(midiNote(5), -24)).toBe(0);
  });

  it('relocates a note into another octave, keeping its pitch class', () => {
    const fSharp3 = parseNote('F#3');
    const relocated = toOctave(fSharp3, 6);
    expect(noteName(relocated)).toBe('F#6');
    expect(isEnharmonic(fSharp3, relocated)).toBe(true);
  });

  it('measures signed distance between notes', () => {
    expect(semitonesBetween(midiNote(60), midiNote(67))).toBe(7);
    expect(semitonesBetween(midiNote(67), midiNote(60))).toBe(-7);
  });
});
