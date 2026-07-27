import { describe, expect, it } from 'vitest';

import {
  A4_FREQUENCY,
  beats,
  beatsToSeconds,
  beatsToTicks,
  bpm,
  clamp,
  frequencyToMidiNote,
  hertz,
  MAX_BPM,
  midiNote,
  midiNoteToFrequency,
  MIN_BPM,
  PPQN,
  quantize,
  seconds,
  secondsToBeats,
  ticksToBeats,
} from '@/core/units';

describe('tempo conversions', () => {
  it('maps 120 BPM to half a second per beat', () => {
    expect(beatsToSeconds(beats(1), bpm(120))).toBeCloseTo(0.5);
    expect(beatsToSeconds(beats(4), bpm(120))).toBeCloseTo(2);
  });

  it('round-trips beats through seconds at awkward tempi', () => {
    for (const tempo of [67, 91.5, 133, 174]) {
      const original = beats(3.25);
      const restored = secondsToBeats(beatsToSeconds(original, bpm(tempo)), bpm(tempo));
      expect(restored).toBeCloseTo(original, 10);
    }
  });

  it('clamps tempo into the supported range rather than throwing', () => {
    expect(bpm(5)).toBe(MIN_BPM);
    expect(bpm(9000)).toBe(MAX_BPM);
    expect(bpm(128)).toBe(128);
  });

  it('rejects a non-finite tempo', () => {
    expect(() => bpm(Number.NaN)).toThrow(RangeError);
    expect(() => bpm(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('tick grid', () => {
  it('places common note values on exact integers', () => {
    // The point of PPQN=96: triplets and sixteenths must not produce fractions.
    expect(beatsToTicks(beats(1 / 3))).toBe(32);
    expect(beatsToTicks(beats(1 / 4))).toBe(24);
    expect(beatsToTicks(beats(1 / 6))).toBe(16);
    expect(beatsToTicks(beats(1))).toBe(PPQN);
  });

  it('round-trips whole beats', () => {
    expect(ticksToBeats(beatsToTicks(beats(7)))).toBe(7);
  });
});

describe('pitch conversions', () => {
  it('anchors MIDI note 69 at 440 Hz', () => {
    expect(midiNoteToFrequency(midiNote(69))).toBeCloseTo(A4_FREQUENCY);
  });

  it('doubles frequency every twelve semitones', () => {
    const a4 = midiNoteToFrequency(midiNote(69));
    const a5 = midiNoteToFrequency(midiNote(81));
    expect(a5 / a4).toBeCloseTo(2);
  });

  it('round-trips note numbers through frequency', () => {
    for (const note of [0, 21, 60, 69, 100, 127]) {
      expect(frequencyToMidiNote(midiNoteToFrequency(midiNote(note)))).toBeCloseTo(note, 8);
    }
  });

  it('clamps to the legal MIDI range', () => {
    expect(midiNote(-40)).toBe(0);
    expect(midiNote(9001)).toBe(127);
  });

  it('rejects a non-positive frequency', () => {
    expect(() => frequencyToMidiNote(hertz(0))).toThrow(RangeError);
    expect(() => frequencyToMidiNote(hertz(-440))).toThrow(RangeError);
  });
});

describe('quantize', () => {
  it('snaps to the nearest grid multiple', () => {
    const sixteenth = beats(0.25);
    expect(quantize(beats(0.26), sixteenth)).toBeCloseTo(0.25);
    expect(quantize(beats(0.4), sixteenth)).toBeCloseTo(0.5);
    expect(quantize(beats(1.9), beats(1))).toBeCloseTo(2);
  });

  it('rejects a non-positive grid', () => {
    expect(() => quantize(beats(1), beats(0))).toThrow(RangeError);
  });
});

describe('clamp', () => {
  it('restricts values to the range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(50, 0, 10)).toBe(10);
  });

  it('rejects an inverted range, which is always a caller bug', () => {
    expect(() => clamp(1, 10, 0)).toThrow(RangeError);
  });
});

describe('unit branding', () => {
  it('keeps distinct units from being interchanged', () => {
    // Compile-time guarantee, asserted here for documentation value: passing
    // Seconds where Beats is expected is a type error, so the following would
    // not compile without the cast.
    const duration = seconds(2);
    // @ts-expect-error Seconds is not assignable to Beats
    const invalid: ReturnType<typeof beats> = duration;
    expect(invalid).toBe(2);
  });
});
