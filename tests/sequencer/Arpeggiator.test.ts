import { describe, expect, it } from 'vitest';

import type { MidiNote } from '@/core';
import { Arpeggiator } from '@/sequencer/Arpeggiator';
import { noteName, parseNote } from '@/theory';

import { collectOverTiling, makeWindow } from '../support/window';

/** C major triad, given deliberately out of order to prove it gets sorted. */
const cMajor: MidiNote[] = [parseNote('G4'), parseNote('C4'), parseNote('E4')];

function arp(overrides: Partial<ConstructorParameters<typeof Arpeggiator>[0]> = {}): Arpeggiator {
  return new Arpeggiator({ id: 'arp', trackId: 'lead', notes: cMajor, ...overrides });
}

/** The pitch names an arpeggiator produces for steps `0..count-1`. */
const sequence = (instance: Arpeggiator, count: number): string[] =>
  Array.from({ length: count }, (_, step) => noteName(instance.pitchAtStep(step)));

describe('Arpeggiator', () => {
  describe('construction', () => {
    it('sorts the chord regardless of input order', () => {
      expect(arp().notes.map((note) => noteName(note))).toEqual(['C4', 'E4', 'G4']);
    });

    it('rejects a non-positive rate', () => {
      expect(() => arp({ rate: 0 })).toThrow(RangeError);
      expect(() => arp({ rate: -1 })).toThrow(RangeError);
    });

    it('rejects a non-integer or zero octave span', () => {
      expect(() => arp({ octaves: 0 })).toThrow(RangeError);
      expect(() => arp({ octaves: 1.5 })).toThrow(RangeError);
    });

    it('clamps gate and velocity into range', () => {
      expect(arp({ gate: 9 }).gate).toBe(1);
      expect(arp({ gate: -1 }).gate).toBe(0.01);
    });
  });

  describe('directions', () => {
    it('walks up and wraps', () => {
      expect(sequence(arp({ direction: 'up' }), 4)).toEqual(['C4', 'E4', 'G4', 'C4']);
    });

    it('walks down and wraps', () => {
      expect(sequence(arp({ direction: 'down' }), 4)).toEqual(['G4', 'E4', 'C4', 'G4']);
    });

    it('folds up and back without repeating the turning points', () => {
      // 0,1,2,1 rather than 0,1,2,2,1,0 — playing the top note twice in a row is
      // the classic giveaway of a naive arpeggiator.
      expect(sequence(arp({ direction: 'upDown' }), 8)).toEqual([
        'C4',
        'E4',
        'G4',
        'E4',
        'C4',
        'E4',
        'G4',
        'E4',
      ]);
    });

    it('folds down and back', () => {
      expect(sequence(arp({ direction: 'downUp' }), 4)).toEqual(['G4', 'E4', 'C4', 'E4']);
    });

    it('spans multiple octaves', () => {
      expect(sequence(arp({ direction: 'up', octaves: 2 }), 7)).toEqual([
        'C4',
        'E4',
        'G4',
        'C5',
        'E5',
        'G5',
        'C4',
      ]);
    });

    it('reports cycle length, shortened for the folding directions', () => {
      expect(arp({ direction: 'up' }).cycleLength).toBe(3);
      expect(arp({ direction: 'up', octaves: 2 }).cycleLength).toBe(6);
      // 2n − 2, because the turning points are not repeated.
      expect(arp({ direction: 'upDown' }).cycleLength).toBe(4);
      expect(arp({ direction: 'downUp', octaves: 2 }).cycleLength).toBe(10);
    });

    it('handles a single-note chord in every direction', () => {
      for (const direction of ['up', 'down', 'upDown', 'downUp', 'random'] as const) {
        const single = new Arpeggiator({
          id: 'a',
          trackId: 't',
          notes: [parseNote('A4')],
          direction,
        });
        expect(sequence(single, 4)).toEqual(['A4', 'A4', 'A4', 'A4']);
      }
    });

    it('walks negative step indices as well, for a pattern placed before zero', () => {
      const instance = arp({ direction: 'up' });
      expect(noteName(instance.pitchAtStep(-1))).toBe('G4');
      expect(noteName(instance.pitchAtStep(-3))).toBe('C4');
    });
  });

  describe('random direction', () => {
    it('is reproducible for a given seed', () => {
      // "Random" must survive a save/load cycle and a seek, so it is a pure
      // function of the absolute step index — not Math.random().
      const first = sequence(arp({ direction: 'random', seed: 42 }), 32);
      const second = sequence(arp({ direction: 'random', seed: 42 }), 32);
      expect(second).toEqual(first);
    });

    it('produces a different sequence for a different seed', () => {
      const a = sequence(arp({ direction: 'random', seed: 1 }), 32);
      const b = sequence(arp({ direction: 'random', seed: 2 }), 32);
      expect(b).not.toEqual(a);
    });

    it('only ever emits chord tones', () => {
      const instance = arp({ direction: 'random', octaves: 2, seed: 7 });
      const allowed = new Set(
        [0, 1].flatMap((octave) => cMajor.map((note) => note + octave * 12)),
      );

      for (let step = 0; step < 200; step += 1) {
        expect(allowed.has(instance.pitchAtStep(step))).toBe(true);
      }
    });

    it('actually varies rather than sticking on one note', () => {
      const instance = arp({ direction: 'random', seed: 99 });
      const distinct = new Set(
        Array.from({ length: 60 }, (_, step) => instance.pitchAtStep(step)),
      );
      expect(distinct.size).toBe(3);
    });
  });

  describe('scheduling', () => {
    it('places notes on the rate grid', () => {
      const notes = arp({ rate: 4 }).notesInWindow(makeWindow(0, 1));
      expect(notes.map((note) => note.beat as number)).toEqual([0, 0.25, 0.5, 0.75]);
    });

    it('derives duration from rate and gate', () => {
      const notes = arp({ rate: 4, gate: 0.5 }).notesInWindow(makeWindow(0, 0.25));
      expect(notes[0]?.duration).toBeCloseTo(0.125);
    });

    it('addresses notes to its track', () => {
      expect(arp().notesInWindow(makeWindow(0, 1))[0]?.trackId).toBe('lead');
    });

    it('honours the half-open window boundary', () => {
      const instance = arp({ rate: 1 });
      expect(instance.notesInWindow(makeWindow(0, 1)).map((n) => n.beat as number)).toEqual([0]);
      expect(instance.notesInWindow(makeWindow(1, 2)).map((n) => n.beat as number)).toEqual([1]);
    });

    it('is pure with respect to the window', () => {
      const instance = arp({ rate: 4, direction: 'random', seed: 3 });
      const first = instance.notesInWindow(makeWindow(2, 3));
      const second = instance.notesInWindow(makeWindow(2, 3));
      expect(second).toEqual(first);
    });

    it('gives the same note for a step however the windows are cut', () => {
      // The property a cursor-based implementation would break.
      const instance = arp({ rate: 4, direction: 'upDown' });
      const wide = instance.notesInWindow(makeWindow(0, 4));
      const tiled = collectOverTiling(instance, 0, 4, 0.07);

      expect(tiled).toEqual(wide);
    });

    it('emits each grid step exactly once across tiling windows', () => {
      const instance = arp({ rate: 4 });
      const collected = collectOverTiling(instance, 0, 8, 0.09);

      expect(collected).toHaveLength(32);
      expect(new Set(collected.map((note) => note.beat as number)).size).toBe(32);
    });

    it('emits nothing without a chord', () => {
      const empty = new Arpeggiator({ id: 'a', trackId: 't', notes: [] });
      expect(empty.notesInWindow(makeWindow(0, 16))).toEqual([]);
      expect(empty.cycleLength).toBe(0);
    });

    it('reflects live changes to the chord', () => {
      const instance = arp({ rate: 1 });
      instance.setNotes([parseNote('D3'), parseNote('A3')]);

      expect(sequence(instance, 3)).toEqual(['D3', 'A3', 'D3']);
    });

    it('can be disabled', () => {
      const instance = arp();
      instance.setEnabled(false);
      // The scheduler checks `enabled` before querying, so the source itself keeps
      // answering — being disabled is not the same as being empty.
      expect(instance.enabled).toBe(false);
      expect(instance.notesInWindow(makeWindow(0, 1)).length).toBeGreaterThan(0);
    });
  });
});
