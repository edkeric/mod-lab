import { beforeEach, describe, expect, it, vi } from 'vitest';

import { beats, ManualTicker, midiNote } from '@/core';
import { registerBuiltInEffects } from '@/effects';
import { registerBuiltInInstruments } from '@/modules';
import { Arpeggiator } from '@/sequencer';
import { Studio } from '@/Studio';

import {
  createTestContext,
  type FakeAudioContext,
  type FakeOscillatorNode,
} from './support/FakeAudioContext';

registerBuiltInInstruments();
registerBuiltInEffects();

/**
 * End-to-end tests for the whole stack.
 *
 * A studio driven by a fake audio context and a hand-fired ticker: pattern, transport,
 * scheduler, engine and instrument all participate, with no audio hardware and no
 * waiting. This is the payoff of injecting both the clock and the ticker — the entire
 * chain from "a step is on" to "an oscillator was told to start at t=0.5" is a
 * deterministic assertion.
 */
describe('Studio', () => {
  let fake: FakeAudioContext;
  let ticker: ManualTicker;
  let studio: Studio;

  beforeEach(() => {
    const created = createTestContext();
    fake = created.fake;
    ticker = new ManualTicker();
    // 120 BPM: one beat is half a second.
    studio = new Studio({ context: created.context, ticker, bpm: 120, lookahead: 0.1 });
  });

  /** Advances the audio clock in small steps, ticking as the real loop would. */
  function run(durationSeconds: number, stepSeconds = 0.02): void {
    const steps = Math.round(durationSeconds / stepSeconds);
    for (let i = 0; i < steps; i += 1) {
      fake.advance(stepSeconds);
      ticker.tick();
    }
  }

  /** A drum track with a kick on every beat of a one-bar pattern. */
  function fourOnTheFloor(): void {
    studio.createTrack({ id: 'drums', instrumentId: 'drumKit' });
    const pattern = studio.createPattern({
      id: 'beat',
      trackId: 'drums',
      lengthBeats: 4,
      stepsPerBeat: 4,
    });
    for (const step of [0, 4, 8, 12]) {
      pattern.setStep(step, { pitch: midiNote(36), velocity: 1, length: 1 });
    }
  }

  describe('wiring', () => {
    it('drives the transport from the audio clock, not the system clock', () => {
      studio.transport.start();
      fake.advance(1);
      expect(studio.transport.position).toBeCloseTo(2);
    });

    it('exposes the audio clock as the current time', () => {
      fake.advance(3);
      expect(studio.currentTime).toBe(3);
    });

    it('starts stopped', () => {
      expect(studio.isPlaying).toBe(false);
      expect(studio.transport.state).toBe('stopped');
    });
  });

  describe('playback', () => {
    it('plays a pattern through to scheduled oscillators', async () => {
      fourOnTheFloor();
      await studio.play();

      run(2);

      // One bar at 120 BPM is two seconds: four kicks, each an oscillator started at
      // its own beat. A fifth is already scheduled at t=2.0 — the downbeat of the next
      // bar, placed in advance by the 0.1 s lookahead. That extra note is the whole
      // mechanism working, not an off-by-one.
      const oscillators = fake.nodesOfKind('oscillator') as FakeOscillatorNode[];
      const startTimes = oscillators.map((osc) => osc.startTime ?? -1).sort((a, b) => a - b);

      expect(startTimes).toEqual([
        expect.closeTo(0, 6),
        expect.closeTo(0.5, 6),
        expect.closeTo(1.0, 6),
        expect.closeTo(1.5, 6),
        expect.closeTo(2.0, 6),
      ]);
    });

    it('schedules ahead of the clock rather than reacting to it', async () => {
      fourOnTheFloor();
      await studio.play();

      // A single tick at t=0 must already have placed the first note, before any time
      // has passed at all.
      ticker.tick();
      expect(fake.nodesOfKind('oscillator')).toHaveLength(1);
    });

    it('reinterprets the arrangement when the tempo changes', async () => {
      fourOnTheFloor();
      await studio.play();
      run(1);
      const afterOneSecond = fake.nodesOfKind('oscillator').length;

      studio.transport.setBpm(240);
      run(1);

      // Twice the tempo fits twice as many beats into the same second.
      const added = fake.nodesOfKind('oscillator').length - afterOneSecond;
      expect(added).toBeGreaterThan(afterOneSecond);
    });

    it('loops the transport, replaying the pattern', async () => {
      fourOnTheFloor();
      studio.transport.setLoop({ start: beats(0), end: beats(1) });
      await studio.play();

      run(2);

      // A one-beat loop at 120 BPM repeats every half second.
      expect(fake.nodesOfKind('oscillator').length).toBeGreaterThanOrEqual(4);
    });

    it('emits nothing while paused', async () => {
      fourOnTheFloor();
      await studio.play();
      run(0.6);
      const beforePause = fake.nodesOfKind('oscillator').length;

      studio.pause();
      run(2);

      expect(fake.nodesOfKind('oscillator').length).toBe(beforePause);
      expect(studio.transport.state).toBe('paused');
    });

    it('resumes from where it paused', async () => {
      fourOnTheFloor();
      await studio.play();
      run(0.6);
      studio.pause();
      const position = studio.transport.position;

      fake.advance(5);
      expect(studio.transport.position).toBeCloseTo(position);

      await studio.play();
      run(0.2);
      expect(studio.transport.position).toBeGreaterThan(position);
    });

    it('silences sounding voices on stop', async () => {
      fourOnTheFloor();
      const allNotesOff = vi.spyOn(studio.engine, 'allNotesOff');
      await studio.play();
      run(0.6);

      studio.stop();

      // A note with a long release must not keep sounding after the stop button.
      expect(allNotesOff).toHaveBeenCalled();
      expect(studio.transport.position).toBe(0);
    });

    it('panics independently of the transport', () => {
      fourOnTheFloor();
      const allNotesOff = vi.spyOn(studio.engine, 'allNotesOff');
      studio.panic();
      expect(allNotesOff).toHaveBeenCalledOnce();
    });
  });

  describe('sources', () => {
    it('accepts a generative source alongside stored patterns', async () => {
      studio.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      studio.addSource(
        new Arpeggiator({
          id: 'arp',
          trackId: 'lead',
          notes: [midiNote(60), midiNote(64), midiNote(67)],
          rate: 4,
        }),
      );

      await studio.play();
      run(1);

      // Sixteenths at 120 BPM: eight notes per second, two oscillators per polysynth
      // voice. The scheduler cannot tell a generated source from a stored one.
      expect(fake.nodesOfKind('oscillator').length).toBeGreaterThanOrEqual(8);
    });

    it('tracks patterns and generative sources separately', () => {
      fourOnTheFloor();
      studio.addSource(new Arpeggiator({ id: 'arp', trackId: 'drums', notes: [midiNote(60)] }));

      expect(studio.patterns.map((pattern) => pattern.id)).toEqual(['beat']);
      expect(studio.sourceIds).toEqual(['beat', 'arp']);
    });

    it('replaces a source registered under an existing id', () => {
      studio.addSource(new Arpeggiator({ id: 'arp', trackId: 'x', notes: [midiNote(60)] }));
      studio.addSource(new Arpeggiator({ id: 'arp', trackId: 'y', notes: [midiNote(62)] }));

      expect(studio.sourceIds).toEqual(['arp']);
      expect(studio.scheduler.sources).toHaveLength(1);
    });

    it('removes a source by id and via the returned disposer', () => {
      const remove = studio.addSource(
        new Arpeggiator({ id: 'arp', trackId: 'x', notes: [midiNote(60)] }),
      );
      remove();
      expect(studio.sourceIds).toEqual([]);

      fourOnTheFloor();
      expect(studio.removeSource('beat')).toBe(true);
      expect(studio.removeSource('beat')).toBe(false);
      expect(studio.getPattern('beat')).toBeUndefined();
    });

    it('reports source changes', () => {
      const added = vi.fn();
      const removed = vi.fn();
      studio.events.on('studio:sourceAdded', added);
      studio.events.on('studio:sourceRemoved', removed);

      fourOnTheFloor();
      studio.removeSource('beat');

      expect(added).toHaveBeenCalledWith({ sourceId: 'beat' });
      expect(removed).toHaveBeenCalledWith({ sourceId: 'beat' });
    });

    it('stops emitting once a pattern is removed mid-playback', async () => {
      fourOnTheFloor();
      await studio.play();
      run(0.6);
      const before = fake.nodesOfKind('oscillator').length;

      studio.removeSource('beat');
      run(2);

      expect(fake.nodesOfKind('oscillator').length).toBe(before);
    });
  });

  describe('clear and dispose', () => {
    it('clears tracks, sources and the loop', () => {
      fourOnTheFloor();
      studio.transport.setLoop({ start: beats(0), end: beats(2) });

      studio.clear();

      expect(studio.engine.tracks).toEqual([]);
      expect(studio.sourceIds).toEqual([]);
      expect(studio.patterns).toEqual([]);
      expect(studio.transport.loop).toBeUndefined();
      expect(studio.transport.state).toBe('stopped');
    });

    it('is safe to dispose twice and refuses to play afterwards', async () => {
      fourOnTheFloor();
      studio.dispose();

      expect(() => studio.dispose()).not.toThrow();
      await expect(studio.play()).rejects.toThrow(/disposed/);
    });

    it('stops the ticker on dispose', async () => {
      await studio.play();
      expect(ticker.isRunning).toBe(true);

      studio.dispose();
      expect(ticker.isRunning).toBe(false);
    });
  });
});
