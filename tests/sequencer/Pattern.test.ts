import { beforeEach, describe, expect, it, vi } from 'vitest';

import { midiNote } from '@/core';
import { Pattern } from '@/sequencer/Pattern';

import { collectOverTiling, makeWindow } from '../support/window';

describe('Pattern', () => {
  let pattern: Pattern;

  beforeEach(() => {
    // One bar of sixteenths: 4 beats × 4 steps = 16 steps.
    pattern = new Pattern({ id: 'p1', trackId: 'drums', lengthBeats: 4, stepsPerBeat: 4 });
  });

  describe('grid', () => {
    it('derives step count from length and resolution', () => {
      expect(pattern.stepCount).toBe(16);
      expect(pattern.stepDuration).toBeCloseTo(0.25);
      expect(pattern.steps).toHaveLength(16);
    });

    it('supports other resolutions, including triplets', () => {
      const triplets = new Pattern({ id: 'p', trackId: 't', lengthBeats: 2, stepsPerBeat: 3 });
      expect(triplets.stepCount).toBe(6);
      expect(triplets.stepDuration).toBeCloseTo(1 / 3);
    });

    it('rejects a grid that does not divide evenly', () => {
      expect(
        () => new Pattern({ id: 'p', trackId: 't', lengthBeats: 1.5, stepsPerBeat: 3 }),
      ).toThrow(RangeError);
    });

    it('rejects a non-positive length or resolution', () => {
      expect(() => new Pattern({ id: 'p', trackId: 't', lengthBeats: 0 })).toThrow(RangeError);
      expect(() => new Pattern({ id: 'p', trackId: 't', stepsPerBeat: 0 })).toThrow(RangeError);
      expect(() => new Pattern({ id: 'p', trackId: 't', stepsPerBeat: 2.5 })).toThrow(RangeError);
    });
  });

  describe('editing', () => {
    it('writes and reads a step', () => {
      pattern.setStep(0, { pitch: midiNote(36), velocity: 0.9, length: 2 });
      expect(pattern.getStep(0)).toEqual({ pitch: 36, velocity: 0.9, length: 2 });
    });

    it('normalises velocity and length on write', () => {
      // A zero-length note would play inaudibly and look like a scheduler bug.
      pattern.setStep(1, { pitch: midiNote(38), velocity: 5, length: 0 });
      expect(pattern.getStep(1)).toEqual({ pitch: 38, velocity: 1, length: 1 });

      pattern.setStep(2, { pitch: midiNote(38), velocity: -3, length: 2.6 });
      expect(pattern.getStep(2)?.velocity).toBe(0);
      expect(pattern.getStep(2)?.length).toBe(3);
    });

    it('toggles a step on and off', () => {
      expect(pattern.toggleStep(4)).toBe(true);
      expect(pattern.getStep(4)).toBeDefined();
      expect(pattern.toggleStep(4)).toBe(false);
      expect(pattern.getStep(4)).toBeUndefined();
    });

    it('accepts a template when toggling on', () => {
      pattern.toggleStep(0, { pitch: midiNote(42), velocity: 0.5 });
      expect(pattern.getStep(0)).toEqual({ pitch: 42, velocity: 0.5, length: 1 });
    });

    it('counts filled steps', () => {
      pattern.toggleStep(0);
      pattern.toggleStep(4);
      pattern.toggleStep(8);
      expect(pattern.filledCount).toBe(3);

      pattern.clear();
      expect(pattern.filledCount).toBe(0);
    });

    it('rejects an out-of-range index', () => {
      expect(() => pattern.setStep(16, { pitch: midiNote(60), velocity: 1, length: 1 })).toThrow(
        RangeError,
      );
      expect(() => pattern.clearStep(-1)).toThrow(RangeError);
      expect(() => pattern.toggleStep(1.5)).toThrow(RangeError);
    });

    it('reports edits', () => {
      const listener = vi.fn();
      pattern.events.on('pattern:step', listener);

      pattern.toggleStep(3);
      pattern.clearStep(3);

      expect(listener).toHaveBeenCalledTimes(2);
      expect(listener.mock.calls[1]?.[0]).toEqual({ index: 3, step: undefined });
    });

    it('exposes steps as a copy', () => {
      pattern.toggleStep(0);
      const snapshot = pattern.steps;
      pattern.toggleStep(1);

      expect(snapshot.filter(Boolean)).toHaveLength(1);
      expect(pattern.steps.filter(Boolean)).toHaveLength(2);
    });
  });

  describe('scheduling', () => {
    beforeEach(() => {
      // A kick on every beat.
      for (const index of [0, 4, 8, 12]) {
        pattern.setStep(index, { pitch: midiNote(36), velocity: 0.9, length: 1 });
      }
    });

    it('places steps at their musical positions', () => {
      const notes = pattern.notesInWindow(makeWindow(0, 4));
      expect(notes.map((note) => note.beat as number)).toEqual([0, 1, 2, 3]);
    });

    it('addresses notes to the pattern track', () => {
      const notes = pattern.notesInWindow(makeWindow(0, 1));
      expect(notes[0]?.trackId).toBe('drums');
    });

    it('derives duration from step length and resolution', () => {
      pattern.setStep(0, { pitch: midiNote(36), velocity: 1, length: 4 });
      const notes = pattern.notesInWindow(makeWindow(0, 1));
      // Four sixteenths is one beat.
      expect(notes[0]?.duration).toBeCloseTo(1);
    });

    it('honours the half-open window boundary', () => {
      // A step exactly on endBeat belongs to the next window, never both.
      expect(pattern.notesInWindow(makeWindow(0, 1)).map((n) => n.beat as number)).toEqual([0]);
      expect(pattern.notesInWindow(makeWindow(1, 2)).map((n) => n.beat as number)).toEqual([1]);
    });

    it('loops indefinitely without an internal cursor', () => {
      const second = pattern.notesInWindow(makeWindow(4, 8));
      const tenth = pattern.notesInWindow(makeWindow(36, 40));

      expect(second.map((n) => n.beat as number)).toEqual([4, 5, 6, 7]);
      expect(tenth.map((n) => n.beat as number)).toEqual([36, 37, 38, 39]);
    });

    it('handles a window spanning a loop boundary', () => {
      const notes = pattern.notesInWindow(makeWindow(3.5, 4.5));
      expect(notes.map((n) => n.beat as number)).toEqual([4]);
    });

    it('is pure with respect to the window', () => {
      // Required by the NoteSource contract: a seek can re-query the same window.
      const first = pattern.notesInWindow(makeWindow(0, 2));
      const second = pattern.notesInWindow(makeWindow(0, 2));
      expect(second).toEqual(first);
    });

    it('emits each step exactly once across tiling windows', () => {
      // Four bars at an awkward window size, so boundaries rarely align with steps.
      const collected = collectOverTiling(pattern, 0, 16, 0.07);
      expect(collected).toHaveLength(16);

      const positions = collected.map((note) => note.beat as number);
      expect(new Set(positions).size).toBe(16);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    });

    it('emits nothing from an empty pattern', () => {
      pattern.clear();
      expect(pattern.notesInWindow(makeWindow(0, 16))).toEqual([]);
    });
  });

  describe('enabling', () => {
    it('starts enabled and reports changes', () => {
      const listener = vi.fn();
      pattern.events.on('pattern:enabled', listener);

      expect(pattern.enabled).toBe(true);
      pattern.setEnabled(false);
      pattern.setEnabled(false);

      expect(pattern.enabled).toBe(false);
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  describe('resizing', () => {
    it('preserves notes by musical position, not by index', () => {
      pattern.setStep(0, { pitch: midiNote(36), velocity: 1, length: 1 });
      pattern.setStep(8, { pitch: midiNote(38), velocity: 1, length: 1 });

      // Doubling the resolution must keep the rhythm, not compress it into the
      // first half of the bar.
      pattern.resize(4, 8);

      expect(pattern.stepCount).toBe(32);
      expect(pattern.getStep(0)?.pitch).toBe(36);
      expect(pattern.getStep(16)?.pitch).toBe(38);
      expect(pattern.notesInWindow(makeWindow(0, 4)).map((n) => n.beat as number)).toEqual([0, 2]);
    });

    it('drops notes that fall outside a shortened pattern', () => {
      pattern.setStep(0, { pitch: midiNote(36), velocity: 1, length: 1 });
      pattern.setStep(12, { pitch: midiNote(38), velocity: 1, length: 1 });

      pattern.resize(2);

      expect(pattern.stepCount).toBe(8);
      expect(pattern.filledCount).toBe(1);
      expect(pattern.getStep(0)?.pitch).toBe(36);
    });

    it('reports the new size', () => {
      const listener = vi.fn();
      pattern.events.on('pattern:resized', listener);
      pattern.resize(8);

      expect(listener).toHaveBeenCalledWith({ stepCount: 32 });
    });

    it('validates the new grid', () => {
      expect(() => pattern.resize(1.5, 3)).toThrow(RangeError);
      expect(() => pattern.resize(-1)).toThrow(RangeError);
    });
  });
});
