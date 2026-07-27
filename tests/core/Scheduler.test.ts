import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ManualClock, ManualTicker } from '@/core/clock';
import type { NoteEvent, NoteSource, ScheduledNote, ScheduleWindow } from '@/core/events';
import { Scheduler } from '@/core/Scheduler';
import { Transport } from '@/core/Transport';
import { beats, midiNote, seconds } from '@/core/units';

/** Builds a note on a given beat. Duration is irrelevant to most assertions. */
function note(beat: number, duration = 0.5): NoteEvent {
  return {
    trackId: 'track-1',
    pitch: midiNote(60),
    velocity: 0.8,
    beat: beats(beat),
    duration: beats(duration),
  };
}

/**
 * A source backed by a fixed note list, honouring the window contract.
 *
 * `enabled` is a getter so a test can toggle it, mirroring how a real muted
 * track behaves.
 */
function makeSource(notes: readonly NoteEvent[], id = 'src') {
  let enabled = true;
  const queriedWindows: ScheduleWindow[] = [];

  const source: NoteSource = {
    id,
    get enabled() {
      return enabled;
    },
    notesInWindow(window) {
      queriedWindows.push(window);
      return notes.filter((n) => n.beat >= window.startBeat && n.beat < window.endBeat);
    },
  };

  return {
    source,
    queriedWindows,
    setEnabled(value: boolean) {
      enabled = value;
    },
  };
}

describe('Scheduler', () => {
  let clock: ManualClock;
  let ticker: ManualTicker;
  let transport: Transport;
  let scheduler: Scheduler;
  let emitted: ScheduledNote[];

  beforeEach(() => {
    clock = new ManualClock();
    ticker = new ManualTicker();
    // 120 BPM: one beat = 0.5 s. Lookahead 0.1 s = 0.2 beats.
    transport = new Transport({ clock, bpm: 120 });
    scheduler = new Scheduler({ clock, ticker, transport, lookahead: 0.1 });
    emitted = [];
    scheduler.events.on('scheduler:note', (n) => emitted.push(n));
  });

  /** Advances the clock in small steps, ticking after each, as a real loop would. */
  function run(durationSeconds: number, stepSeconds = 0.02): void {
    const steps = Math.round(durationSeconds / stepSeconds);
    for (let i = 0; i < steps; i += 1) {
      clock.advanceBy(seconds(stepSeconds));
      ticker.tick();
    }
  }

  describe('lifecycle', () => {
    it('reports running state and starts the ticker', () => {
      expect(scheduler.isRunning).toBe(false);
      scheduler.start();
      expect(scheduler.isRunning).toBe(true);
      expect(ticker.isRunning).toBe(true);

      scheduler.stop();
      expect(scheduler.isRunning).toBe(false);
      expect(ticker.isRunning).toBe(false);
    });

    it('emits nothing while the transport is not playing', () => {
      scheduler.addSource(makeSource([note(0), note(1)]).source);
      scheduler.start();

      run(2);

      expect(emitted).toHaveLength(0);
    });

    it('stops emitting once disposed', () => {
      scheduler.addSource(makeSource([note(0), note(1), note(2), note(3)]).source);
      scheduler.start();
      transport.start();

      scheduler.dispose();
      run(2);

      expect(emitted).toHaveLength(0);
      expect(ticker.isRunning).toBe(false);
    });
  });

  describe('scheduling', () => {
    it('emits only notes inside the lookahead window', () => {
      scheduler.addSource(makeSource([note(0), note(1), note(2)]).source);
      scheduler.start();
      transport.start();

      // Horizon is 0.2 beats, so only the note on beat 0 is due.
      ticker.tick();

      expect(emitted.map((n) => n.beat)).toEqual([0]);
    });

    it('resolves musical positions to absolute audio time', () => {
      scheduler.addSource(makeSource([note(0), note(1), note(2)]).source);
      scheduler.start();
      transport.start();

      run(1.2);

      const times = emitted.map((n) => ({ beat: n.beat as number, time: n.time as number }));
      expect(times).toEqual([
        { beat: 0, time: expect.closeTo(0, 6) },
        { beat: 1, time: expect.closeTo(0.5, 6) },
        { beat: 2, time: expect.closeTo(1.0, 6) },
      ]);
    });

    it('derives note end time from duration and tempo', () => {
      scheduler.addSource(makeSource([note(0, 2)]).source);
      scheduler.start();
      transport.start();
      ticker.tick();

      const first = emitted[0];
      expect(first).toBeDefined();
      // Two beats at 120 BPM is one second.
      expect((first?.endTime as number) - (first?.time as number)).toBeCloseTo(1, 6);
    });

    it('emits each note exactly once across many overlapping ticks', () => {
      const notes = Array.from({ length: 8 }, (_, i) => note(i));
      scheduler.addSource(makeSource(notes).source);
      scheduler.start();
      transport.start();

      run(4);

      expect(emitted.map((n) => n.beat as number)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    });

    it('produces windows that tile the timeline without gaps or overlap', () => {
      const { source, queriedWindows } = makeSource([]);
      scheduler.addSource(source);
      scheduler.start();
      transport.start();

      run(2);

      expect(queriedWindows.length).toBeGreaterThan(1);
      for (let i = 1; i < queriedWindows.length; i += 1) {
        expect(queriedWindows[i]?.startBeat).toBeCloseTo(queriedWindows[i - 1]?.endBeat ?? -1, 8);
      }
    });

    it('schedules notes ahead of the moment they must sound', () => {
      scheduler.addSource(makeSource(Array.from({ length: 8 }, (_, i) => note(i))).source);
      scheduler.start();
      transport.start();

      const lateness: number[] = [];
      scheduler.events.on('scheduler:note', (n) => {
        lateness.push(clock.now - n.time);
      });

      run(4, 0.02);

      // The note sitting exactly on the playhead when play is pressed is due
      // immediately — it can only be "late" by however long the first tick took
      // to arrive. Everything after it must be strictly in the future, which is
      // the whole point of the lookahead.
      expect(lateness[0]).toBeLessThanOrEqual(0.02);
      expect(lateness.slice(1).every((delta) => delta < 0)).toBe(true);
    });
  });

  describe('sources', () => {
    it('skips disabled sources', () => {
      const muted = makeSource([note(0), note(1)], 'muted');
      const audible = makeSource([note(0), note(1)], 'audible');
      scheduler.addSource(muted.source);
      scheduler.addSource(audible.source);
      muted.setEnabled(false);

      scheduler.start();
      transport.start();
      run(1);

      // Beats 0 and 1 fall inside one second; only the audible source contributes,
      // so two emissions rather than four.
      expect(emitted).toHaveLength(2);
      expect(muted.queriedWindows).toHaveLength(0);
      expect(audible.queriedWindows.length).toBeGreaterThan(0);
    });

    it('removes a source via the returned disposer', () => {
      const first = makeSource([note(0), note(1), note(2), note(3)]);
      const remove = scheduler.addSource(first.source);

      scheduler.start();
      transport.start();
      run(0.6);
      const beforeRemoval = emitted.length;

      remove();
      run(2);

      expect(emitted).toHaveLength(beforeRemoval);
      expect(scheduler.sources).toHaveLength(0);
    });

    it('replaces a source registered under an existing id', () => {
      scheduler.addSource(makeSource([note(0)], 'shared').source);
      scheduler.addSource(makeSource([note(0)], 'shared').source);

      expect(scheduler.sources).toHaveLength(1);
    });

    it('discards notes a source reports outside the requested window', () => {
      // A deliberately misbehaving source: without the scheduler's defensive
      // filter these would double-trigger, since windows tile the timeline.
      const rogue: NoteSource = {
        id: 'rogue',
        enabled: true,
        notesInWindow: () => [note(0), note(99)],
      };
      scheduler.addSource(rogue);
      scheduler.start();
      transport.start();

      run(1);

      expect(emitted.map((n) => n.beat as number)).toEqual([0]);
    });
  });

  describe('looping', () => {
    it('re-emits notes on every loop pass', () => {
      transport.setLoop({ start: beats(0), end: beats(1) });
      scheduler.addSource(makeSource([note(0)]).source);
      scheduler.start();
      transport.start();

      // A one-beat loop at 120 BPM repeats every 0.5 s; 2 s spans four passes.
      run(2);

      expect(emitted.length).toBeGreaterThanOrEqual(4);
      expect(emitted.every((n) => n.beat === 0)).toBe(true);
    });

    it('keeps loop-boundary timing evenly spaced', () => {
      transport.setLoop({ start: beats(0), end: beats(2) });
      scheduler.addSource(makeSource([note(0)]).source);
      scheduler.start();
      transport.start();

      run(4);

      const times = emitted.map((n) => n.time as number);
      expect(times.length).toBeGreaterThanOrEqual(4);
      for (let i = 1; i < times.length; i += 1) {
        // A two-beat loop at 120 BPM is exactly one second per pass.
        expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBeCloseTo(1, 6);
      }
    });

    it('bails out instead of spinning when the loop is shorter than a tick', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      transport.setLoop({ start: beats(0), end: beats(0.0005) });
      scheduler.addSource(makeSource([note(0)]).source);
      scheduler.start();
      transport.start();

      expect(() => run(0.5)).not.toThrow();
      expect(warn).toHaveBeenCalled();

      warn.mockRestore();
    });
  });

  describe('transport interaction', () => {
    it('does not replay notes already scheduled when the tempo changes', () => {
      scheduler.addSource(makeSource(Array.from({ length: 8 }, (_, i) => note(i))).source);
      scheduler.start();
      transport.start();

      run(1);
      transport.setBpm(180);
      run(2);

      const beatsEmitted = emitted.map((n) => n.beat as number);
      expect(new Set(beatsEmitted).size).toBe(beatsEmitted.length);
    });

    it('picks up from the new position after a seek', () => {
      scheduler.addSource(makeSource(Array.from({ length: 8 }, (_, i) => note(i))).source);
      scheduler.start();
      transport.start();

      run(0.6);
      emitted.length = 0;
      transport.seek(beats(6));
      run(1);

      expect(emitted.map((n) => n.beat as number)).toEqual([6, 7]);
    });

    it('rejects a non-positive lookahead', () => {
      expect(() => new Scheduler({ clock, ticker, transport, lookahead: 0 })).toThrow(RangeError);
      expect(() => new Scheduler({ clock, ticker, transport, lookahead: -1 })).toThrow(RangeError);
    });
  });
});
