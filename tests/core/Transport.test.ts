import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ManualClock } from '@/core/clock';
import { Transport } from '@/core/Transport';
import { beats, seconds } from '@/core/units';

describe('Transport', () => {
  let clock: ManualClock;
  let transport: Transport;

  beforeEach(() => {
    clock = new ManualClock();
    // 120 BPM keeps the arithmetic legible: one beat is exactly half a second.
    transport = new Transport({ clock, bpm: 120 });
  });

  describe('initial state', () => {
    it('starts stopped at the origin', () => {
      expect(transport.state).toBe('stopped');
      expect(transport.isPlaying).toBe(false);
      expect(transport.position).toBe(0);
    });

    it('defaults to 120 BPM in 4/4', () => {
      const plain = new Transport({ clock });
      expect(plain.bpm).toBe(120);
      expect(plain.timeSignature).toEqual({ numerator: 4, denominator: 4 });
      expect(plain.beatsPerBar).toBe(4);
    });
  });

  describe('position derivation', () => {
    it('does not advance while stopped, however far the clock moves', () => {
      clock.advanceBy(seconds(10));
      expect(transport.position).toBe(0);
    });

    it('advances with the clock while playing', () => {
      transport.start();
      clock.advanceBy(seconds(1));
      expect(transport.position).toBeCloseTo(2);
      clock.advanceBy(seconds(0.5));
      expect(transport.position).toBeCloseTo(3);
    });

    it('freezes the position on pause and resumes from it', () => {
      transport.start();
      clock.advanceBy(seconds(1));
      transport.pause();

      expect(transport.state).toBe('paused');
      expect(transport.position).toBeCloseTo(2);

      // Time passing while paused must not move the playhead.
      clock.advanceBy(seconds(5));
      expect(transport.position).toBeCloseTo(2);

      transport.start();
      clock.advanceBy(seconds(1));
      expect(transport.position).toBeCloseTo(4);
    });

    it('returns to the origin on stop', () => {
      transport.start();
      clock.advanceBy(seconds(2));
      transport.stop();

      expect(transport.state).toBe('stopped');
      expect(transport.position).toBe(0);
    });
  });

  describe('tempo', () => {
    it('preserves the current position across a tempo change', () => {
      transport.start();
      clock.advanceBy(seconds(1));
      expect(transport.position).toBeCloseTo(2);

      transport.setBpm(60);

      // Re-anchoring means the playhead must not jump...
      expect(transport.position).toBeCloseTo(2);
      // ...and subsequent time is interpreted at the new tempo (1 beat/second).
      clock.advanceBy(seconds(1));
      expect(transport.position).toBeCloseTo(3);
    });

    it('emits once per actual change and ignores a no-op', () => {
      const onTempo = vi.fn();
      transport.events.on('transport:tempo', onTempo);

      transport.setBpm(140);
      transport.setBpm(140);

      expect(onTempo).toHaveBeenCalledTimes(1);
      expect(onTempo.mock.calls[0]?.[0]).toEqual({ bpm: 140 });
    });
  });

  describe('seeking', () => {
    it('jumps while stopped and while playing', () => {
      transport.seek(beats(8));
      expect(transport.position).toBe(8);

      transport.start();
      transport.seek(beats(16));
      clock.advanceBy(seconds(0.5));
      expect(transport.position).toBeCloseTo(17);
    });

    it('clamps a negative target to the origin', () => {
      transport.seek(beats(-5));
      expect(transport.position).toBe(0);
    });
  });

  describe('looping', () => {
    it('wraps the position at the loop end', () => {
      transport.setLoop({ start: beats(0), end: beats(4) });
      transport.start();

      // Four beats is two seconds at 120 BPM; 2.5 s is one beat past the end.
      clock.advanceBy(seconds(2.5));
      expect(transport.position).toBeCloseTo(1);
    });

    it('wraps repeatedly over many loop passes', () => {
      transport.setLoop({ start: beats(2), end: beats(4) });
      transport.seek(beats(2));
      transport.start();

      // Loop is 2 beats = 1 s. After 3.5 s we are half a beat past a boundary.
      clock.advanceBy(seconds(3.5));
      expect(transport.position).toBeCloseTo(3);
    });

    it('returns to the loop start on stop', () => {
      transport.setLoop({ start: beats(4), end: beats(8) });
      transport.start();
      clock.advanceBy(seconds(1));
      transport.stop();

      expect(transport.position).toBe(4);
    });

    it('pulls a playhead beyond the new region back inside it', () => {
      transport.seek(beats(32));
      transport.setLoop({ start: beats(0), end: beats(4) });

      expect(transport.position).toBeLessThan(4);
    });

    it('rejects an empty or inverted region', () => {
      expect(() => transport.setLoop({ start: beats(4), end: beats(4) })).toThrow(RangeError);
      expect(() => transport.setLoop({ start: beats(8), end: beats(4) })).toThrow(RangeError);
    });

    it('disables looping when passed undefined', () => {
      transport.setLoop({ start: beats(0), end: beats(4) });
      transport.setLoop(undefined);
      transport.start();

      clock.advanceBy(seconds(4));
      expect(transport.position).toBeCloseTo(8);
    });
  });

  describe('time signature', () => {
    it('derives beats per bar from the denominator', () => {
      transport.setTimeSignature({ numerator: 6, denominator: 8 });
      expect(transport.beatsPerBar).toBeCloseTo(3);

      transport.setTimeSignature({ numerator: 7, denominator: 4 });
      expect(transport.beatsPerBar).toBeCloseTo(7);
    });

    it('rejects nonsensical signatures', () => {
      expect(() => transport.setTimeSignature({ numerator: 0, denominator: 4 })).toThrow(RangeError);
      expect(() => transport.setTimeSignature({ numerator: 4, denominator: 5 })).toThrow(RangeError);
    });
  });

  describe('bar/beat/tick display', () => {
    it('counts bars and beats from one', () => {
      expect(transport.toBarBeatTick(beats(0))).toEqual({ bar: 1, beat: 1, tick: 0 });
      expect(transport.toBarBeatTick(beats(4))).toEqual({ bar: 2, beat: 1, tick: 0 });
      expect(transport.toBarBeatTick(beats(5.5))).toEqual({ bar: 2, beat: 2, tick: 48 });
    });
  });

  describe('state transitions', () => {
    it('ignores redundant calls', () => {
      const onStart = vi.fn();
      const onStop = vi.fn();
      transport.events.on('transport:start', onStart);
      transport.events.on('transport:stop', onStop);

      transport.start();
      transport.start();
      transport.stop();
      transport.stop();

      expect(onStart).toHaveBeenCalledTimes(1);
      expect(onStop).toHaveBeenCalledTimes(1);
    });

    it('ignores pause while not playing', () => {
      const onPause = vi.fn();
      transport.events.on('transport:pause', onPause);

      transport.pause();
      expect(onPause).not.toHaveBeenCalled();
      expect(transport.state).toBe('stopped');
    });
  });
});
