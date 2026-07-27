/**
 * The lookahead scheduler: turns musical intent into timestamped audio events.
 *
 * ## Why lookahead
 *
 * JavaScript timers are not accurate enough for music. `setInterval(f, 25)` may
 * fire at 25 ms or at 90 ms depending on what else the main thread is doing, and
 * a note placed "now" inherits that jitter — audible immediately as sloppy
 * rhythm. Web Audio solves this by letting us schedule *in advance*:
 * `oscillator.start(when)` is executed by the audio hardware at exactly `when`,
 * regardless of when JavaScript asked for it.
 *
 * So this scheduler never plays anything now. It wakes up on a coarse, jittery
 * ticker and asks: "which notes fall in the next {@link lookahead} seconds?" —
 * then emits them with precise absolute timestamps. As long as a wake-up happens
 * at least once per lookahead window, timing is sample-accurate. The ticker being
 * late merely eats into the safety margin; it cannot smear the beat.
 *
 * ## Tiling the timeline
 *
 * Scheduling state is the pair (`#nextBeat`, `#nextTime`): the next musical
 * position not yet scheduled, and the absolute instant at which it occurs. Each
 * pass consumes half-open segments `[startBeat, endBeat)` and advances the pair,
 * so consecutive windows tile the timeline exactly — every note is emitted once
 * and only once. A loop boundary simply ends a segment early and resumes the next
 * one at the loop start, which is why looping needs no special case anywhere
 * else in the system.
 */

import type { Clock, Ticker } from './clock';
import { EventBus, type Unsubscribe } from './EventBus';
import type { NoteSource, ScheduledNote, ScheduleWindow } from './events';
import type { Transport } from './Transport';
import {
  beats,
  beatsToSeconds,
  seconds,
  secondsToBeats,
  type Beats,
  type Bpm,
  type Seconds,
} from './units';

export interface SchedulerEvents extends Record<string, unknown> {
  /** A note resolved onto the audio timeline and due within the lookahead. */
  'scheduler:note': ScheduledNote;
  /** Emitted once per scheduled segment. Useful for diagnostics and UI readouts. */
  'scheduler:window': { startBeat: Beats; endBeat: Beats; startTime: Seconds };
}

export interface SchedulerOptions {
  readonly clock: Clock;
  readonly ticker: Ticker;
  readonly transport: Transport;
  /** How far ahead to schedule, in seconds. Must exceed the ticker interval. */
  readonly lookahead?: number;
}

/**
 * Upper bound on segments processed per tick.
 *
 * Reached only if something is pathological — a loop region shorter than a
 * single tick, or a clock that jumped forward by minutes. Bailing out keeps a
 * bad state from becoming an unbounded loop on the main thread.
 */
const MAX_SEGMENTS_PER_TICK = 64;

const DEFAULT_LOOKAHEAD = 0.1;

export class Scheduler {
  readonly events = new EventBus<SchedulerEvents>();

  readonly #clock: Clock;
  readonly #ticker: Ticker;
  readonly #transport: Transport;
  readonly #lookahead: number;
  readonly #sources = new Map<string, NoteSource>();
  readonly #transportSubscriptions: Unsubscribe[] = [];

  /** Next musical position not yet scheduled. */
  #nextBeat: Beats = beats(0);
  /** Absolute instant at which {@link nextBeat} occurs. */
  #nextTime: Seconds = seconds(0);

  #running = false;

  constructor(options: SchedulerOptions) {
    this.#clock = options.clock;
    this.#ticker = options.ticker;
    this.#transport = options.transport;
    this.#lookahead = options.lookahead ?? DEFAULT_LOOKAHEAD;

    if (!Number.isFinite(this.#lookahead) || this.#lookahead <= 0) {
      throw new RangeError(`Lookahead must be positive, received ${this.#lookahead}`);
    }

    this.#bindTransport();
  }

  get isRunning(): boolean {
    return this.#running;
  }

  /** Registered sources, in insertion order. */
  get sources(): readonly NoteSource[] {
    return [...this.#sources.values()];
  }

  /**
   * Registers a note source. Returns a function that removes it again.
   *
   * Re-registering the same id replaces the previous source, which is what makes
   * hot-swapping a pattern while playing safe.
   */
  addSource(source: NoteSource): Unsubscribe {
    this.#sources.set(source.id, source);
    return () => {
      this.removeSource(source.id);
    };
  }

  removeSource(id: string): void {
    this.#sources.delete(id);
  }

  /** Starts the lookahead loop. Idempotent. */
  start(): void {
    if (this.#running) {
      return;
    }
    this.#running = true;
    this.#resetTo(this.#transport.position);
    this.#ticker.start(() => {
      this.#onTick();
    });
  }

  /** Stops the lookahead loop. Already-scheduled audio still plays out. */
  stop(): void {
    if (!this.#running) {
      return;
    }
    this.#running = false;
    this.#ticker.stop();
  }

  /** Releases transport subscriptions and listeners. Call on teardown. */
  dispose(): void {
    this.stop();
    for (const unsubscribe of this.#transportSubscriptions) {
      unsubscribe();
    }
    this.#transportSubscriptions.length = 0;
    this.#sources.clear();
    this.events.clear();
  }

  /**
   * Reacts to transport state the scheduler cannot infer on its own.
   *
   * Seeking and (re)starting invalidate the scheduling pair outright. A tempo
   * change does not: the musical position stays valid and only its mapping onto
   * absolute time has to be recomputed — see {@link #resyncTime}.
   */
  #bindTransport(): void {
    const { events } = this.#transport;
    this.#transportSubscriptions.push(
      events.on('transport:start', ({ position, time }) => {
        this.#nextBeat = position;
        this.#nextTime = time;
      }),
      events.on('transport:seek', ({ position }) => {
        this.#resetTo(position);
      }),
      events.on('transport:stop', () => {
        this.#resetTo(this.#transport.position);
      }),
      events.on('transport:loop', () => {
        this.#resetTo(this.#transport.position);
      }),
      events.on('transport:tempo', () => {
        this.#resyncTime();
      }),
    );
  }

  /** Anchors scheduling at `position`, starting from the current instant. */
  #resetTo(position: Beats): void {
    this.#nextBeat = position;
    this.#nextTime = this.#clock.now;
  }

  /**
   * Recomputes when the already-decided next beat occurs, under the new tempo.
   *
   * `#nextBeat` is intentionally preserved: rewinding it would re-emit notes
   * already handed to the hardware (double triggers), and advancing it would
   * silently drop notes. Only the beat-to-time mapping changes.
   */
  #resyncTime(): void {
    const remaining = beats(this.#nextBeat - this.#transport.position);
    const projected = this.#clock.now + Math.max(0, beatsToSeconds(remaining, this.#transport.bpm));
    this.#nextTime = seconds(Math.max(this.#clock.now, projected));
  }

  /**
   * One pass of the lookahead loop.
   *
   * Consumes segments until the scheduling horizon is covered. Each segment is a
   * half-open musical interval mapped to a contiguous stretch of audio time at a
   * single tempo.
   */
  #onTick(): void {
    if (!this.#running || !this.#transport.isPlaying) {
      return;
    }

    const horizon = seconds(this.#clock.now + this.#lookahead);
    const tempo = this.#transport.bpm;
    let segments = 0;

    while (this.#nextTime < horizon) {
      if (++segments > MAX_SEGMENTS_PER_TICK) {
        console.warn(
          `[Scheduler] segment budget exhausted; resynchronising to the transport. ` +
            `Check for a loop region shorter than the ticker interval.`,
        );
        this.#resetTo(this.#transport.position);
        return;
      }

      const loop = this.#transport.loop;

      // A loop region set while the playhead was beyond it leaves the pair
      // outside the region; fold it back in before measuring the segment.
      if (loop && this.#nextBeat >= loop.end) {
        this.#nextBeat = loop.start;
      }

      const startBeat = this.#nextBeat;
      const startTime = this.#nextTime;

      const coverable = secondsToBeats(seconds(horizon - startTime), tempo);
      let endBeat = beats(startBeat + coverable);
      let wrapsAtLoopEnd = false;

      if (loop && endBeat >= loop.end) {
        endBeat = loop.end;
        wrapsAtLoopEnd = true;
      }

      if (endBeat <= startBeat) {
        // Zero-length segment: nothing schedulable without advancing time.
        break;
      }

      this.#emitSegment(startBeat, endBeat, startTime, tempo);

      this.#nextTime = seconds(startTime + beatsToSeconds(beats(endBeat - startBeat), tempo));
      this.#nextBeat = wrapsAtLoopEnd && loop ? loop.start : endBeat;
    }
  }

  /** Queries every enabled source for one segment and emits the resolved notes. */
  #emitSegment(startBeat: Beats, endBeat: Beats, startTime: Seconds, tempo: Bpm): void {
    const window: ScheduleWindow = {
      startBeat,
      endBeat,
      startTime,
      beatToTime: (beat) => seconds(startTime + beatsToSeconds(beats(beat - startBeat), tempo)),
    };

    this.events.emit('scheduler:window', { startBeat, endBeat, startTime });

    for (const source of this.#sources.values()) {
      if (!source.enabled) {
        continue;
      }

      for (const note of source.notesInWindow(window)) {
        // Defensive: a source returning notes outside the requested window would
        // otherwise cause double triggers, since windows tile the timeline.
        if (note.beat < startBeat || note.beat >= endBeat) {
          continue;
        }

        const time = window.beatToTime(note.beat);
        this.events.emit('scheduler:note', {
          ...note,
          time,
          endTime: seconds(time + beatsToSeconds(note.duration, tempo)),
        });
      }
    }
  }
}
