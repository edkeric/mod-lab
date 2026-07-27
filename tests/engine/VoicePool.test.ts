import { describe, expect, it, vi } from 'vitest';

import { midiNote, seconds, type MidiNote, type Seconds } from '@/core';
import { VoicePool, type Voice } from '@/engine/VoicePool';

/** A voice that only records whether and when it was cut short. */
class TestVoice implements Voice {
  killedAt: Seconds | undefined;

  constructor(readonly label: string) {}

  kill(when: Seconds): void {
    this.killedAt = when;
  }
}

describe('VoicePool', () => {
  const note = (value: number): MidiNote => midiNote(value);

  /** Allocates a voice, returning the instance for later assertions. */
  function play(
    pool: VoicePool<TestVoice>,
    pitch: number,
    start: number,
    end: number,
    label = `n${pitch}@${start}`,
  ): TestVoice {
    return pool.allocate(note(pitch), seconds(start), seconds(end), () => new TestVoice(label));
  }

  it('rejects a nonsensical capacity', () => {
    expect(() => new VoicePool({ maxVoices: 0 })).toThrow(RangeError);
    expect(() => new VoicePool({ maxVoices: 2.5 })).toThrow(RangeError);
  });

  it('allocates up to capacity without stealing', () => {
    const pool = new VoicePool<TestVoice>({ maxVoices: 4 });
    const voices = [60, 62, 64, 65].map((pitch) => play(pool, pitch, 0, 10));

    expect(pool.activeCount).toBe(4);
    expect(voices.every((voice) => voice.killedAt === undefined)).toBe(true);
  });

  it('calls the factory only when a slot is available', () => {
    const pool = new VoicePool<TestVoice>({ maxVoices: 1 });
    const factory = vi.fn(() => new TestVoice('x'));

    pool.allocate(note(60), seconds(0), seconds(1), factory);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  describe('same-pitch retrigger', () => {
    it('replaces a sounding voice at the same pitch', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 8 });
      const first = play(pool, 60, 0, 10, 'first');
      const second = play(pool, 60, 1, 11, 'second');

      // Stacking two copies of one pitch doubles its level and reads as a bug.
      expect(first.killedAt).toBe(1);
      expect(second.killedAt).toBeUndefined();
      expect(pool.activeCount).toBe(1);
    });

    it('reports the retrigger', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 8 });
      const listener = vi.fn();
      pool.events.on('voice:retriggered', listener);

      play(pool, 60, 0, 10);
      play(pool, 60, 1, 11);

      expect(listener).toHaveBeenCalledWith({ pitch: 60 });
    });

    it('leaves other pitches alone', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 8 });
      const other = play(pool, 64, 0, 10);
      play(pool, 60, 0, 10);
      play(pool, 60, 1, 11);

      expect(other.killedAt).toBeUndefined();
      expect(pool.isSounding(note(64))).toBe(true);
    });
  });

  describe('stealing', () => {
    it('steals the voice that finishes soonest', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 3 });
      const longest = play(pool, 60, 0, 100, 'longest');
      const shortest = play(pool, 62, 0, 20, 'shortest');
      const middle = play(pool, 64, 0, 50, 'middle');

      play(pool, 67, 1, 100, 'newcomer');

      // The least audible thing to interrupt is the one already nearly over.
      expect(shortest.killedAt).toBe(1);
      expect(longest.killedAt).toBeUndefined();
      expect(middle.killedAt).toBeUndefined();
      expect(pool.activeCount).toBe(3);
    });

    it('breaks ties by age, oldest first', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 2 });
      const older = play(pool, 60, 0, 50, 'older');
      const newer = play(pool, 62, 0, 50, 'newer');

      play(pool, 64, 1, 50, 'newcomer');

      // Same end time: the older allocation goes, so a held chord does not lose
      // the same voice over and over.
      expect(older.killedAt).toBe(1);
      expect(newer.killedAt).toBeUndefined();
    });

    it('reports which pitch was sacrificed', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 1 });
      const listener = vi.fn();
      pool.events.on('voice:stolen', listener);

      play(pool, 60, 0, 50);
      play(pool, 64, 1, 50);

      // `active` is the count remaining after the steal, before the new voice is
      // added — the newcomer is not allocated yet at the moment this fires.
      expect(listener).toHaveBeenCalledWith({ pitch: 64, stolenPitch: 60, active: 0 });
    });

    it('never exceeds capacity under sustained pressure', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 4 });
      for (let i = 0; i < 50; i += 1) {
        play(pool, 40 + i, i * 0.1, i * 0.1 + 100);
        expect(pool.activeCount).toBeLessThanOrEqual(4);
      }
      expect(pool.activeCount).toBe(4);
    });
  });

  describe('reclamation', () => {
    it('frees voices that have finished by the new note time', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 2 });
      const done = play(pool, 60, 0, 1, 'done');
      play(pool, 62, 0, 1, 'alsoDone');

      // Both ended by t=2, so the newcomer takes a freed slot rather than stealing.
      const newcomer = play(pool, 64, 2, 3, 'newcomer');

      expect(done.killedAt).toBeUndefined();
      expect(newcomer.killedAt).toBeUndefined();
      expect(pool.activeCount).toBe(1);
    });

    it('reclaims against the note time, not the wall clock', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 2 });
      play(pool, 60, 0, 1);
      play(pool, 62, 0, 1);

      // Scheduling happens ahead of time: at wall-clock 0 these are still active,
      // but a note placed at t=5 arrives after both have ended.
      expect(pool.reclaimFinished(seconds(0))).toBe(0);
      expect(pool.reclaimFinished(seconds(5))).toBe(2);
      expect(pool.activeCount).toBe(0);
    });

    it('reclaims a voice at exactly its end time', () => {
      // endTime is the instant the voice has finished sounding, so reclaiming the
      // slot at that instant frees it without truncating anything audible.
      const pool = new VoicePool<TestVoice>({ maxVoices: 2 });
      play(pool, 60, 0, 1);
      expect(pool.reclaimFinished(seconds(1))).toBe(1);
      expect(pool.activeCount).toBe(0);
    });
  });

  describe('teardown', () => {
    it('kills everything on killAll', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 8 });
      const voices = [60, 62, 64].map((pitch) => play(pool, pitch, 0, 100));

      pool.killAll(seconds(7));

      expect(voices.map((voice) => voice.killedAt)).toEqual([7, 7, 7]);
      expect(pool.activeCount).toBe(0);
    });

    it('exposes allocations as a copy', () => {
      const pool = new VoicePool<TestVoice>({ maxVoices: 4 });
      play(pool, 60, 0, 10);

      const snapshot = pool.allocations;
      play(pool, 62, 0, 10);

      expect(snapshot).toHaveLength(1);
      expect(pool.allocations).toHaveLength(2);
    });
  });
});
