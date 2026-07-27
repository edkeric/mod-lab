/**
 * Time sources, expressed as interfaces so that timing logic never depends on
 * the environment it happens to run in.
 *
 * Two separate concerns are involved and they are deliberately kept apart:
 *
 * - A {@link Clock} answers "what time is it?". In the browser the authoritative
 *   answer comes from `AudioContext.currentTime`, because that is the timeline
 *   the audio hardware actually schedules against.
 * - A {@link Ticker} answers "wake me up periodically". This is what drives the
 *   scheduler's lookahead loop.
 *
 * Splitting them means the scheduler can be tested with a clock the test steps
 * forward by hand and a ticker the test fires on demand — no audio hardware, no
 * real waiting, and fully deterministic assertions. The Web Audio backed
 * implementation lives in `engine/`, keeping this module free of Web Audio.
 */

import { seconds, type Seconds } from './units';

/** A monotonically non-decreasing source of wall-clock time. */
export interface Clock {
  /** Current time. Must never move backwards. */
  readonly now: Seconds;
}

/** Invoked on every tick of a {@link Ticker}. */
export type TickCallback = () => void;

/** A periodic wake-up source driving the scheduler's lookahead loop. */
export interface Ticker {
  /** Begins invoking `callback` periodically. Calling twice is a no-op. */
  start(callback: TickCallback): void;
  /** Stops invoking the callback. Safe to call when already stopped. */
  stop(): void;
  readonly isRunning: boolean;
}

/**
 * Clock backed by `performance.now()`.
 *
 * Suitable for headless use and for UI animation, but *not* the right source
 * for scheduling audio: it is not the timeline `AudioNode` methods take.
 */
export class PerformanceClock implements Clock {
  get now(): Seconds {
    return seconds(performance.now() / 1000);
  }
}

/**
 * Clock advanced explicitly by the caller.
 *
 * The workhorse of the timing tests: a test can assert exactly which events a
 * scheduler emits between two instants, with no tolerance windows and no
 * flakiness.
 */
export class ManualClock implements Clock {
  #now: Seconds;

  constructor(start: Seconds = seconds(0)) {
    this.#now = start;
  }

  get now(): Seconds {
    return this.#now;
  }

  /** Moves time forward by `delta` seconds. Rejects negative deltas. */
  advanceBy(delta: Seconds): void {
    if (delta < 0) {
      throw new RangeError(`Clock cannot move backwards (delta ${delta})`);
    }
    this.#now = seconds(this.#now + delta);
  }

  /** Moves time forward to an absolute instant. Rejects going backwards. */
  advanceTo(instant: Seconds): void {
    if (instant < this.#now) {
      throw new RangeError(`Clock cannot move backwards (${this.#now} -> ${instant})`);
    }
    this.#now = instant;
  }
}

/**
 * Ticker backed by `setInterval`.
 *
 * The interval is intentionally coarse (milliseconds) — precise timing comes
 * from the scheduler placing events on the audio timeline in advance, not from
 * the wake-up being punctual. See {@link Scheduler} for the reasoning.
 */
export class IntervalTicker implements Ticker {
  readonly #intervalMs: number;
  #handle: ReturnType<typeof setInterval> | undefined;

  constructor(intervalMs = 25) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError(`Ticker interval must be positive, received ${intervalMs}`);
    }
    this.#intervalMs = intervalMs;
  }

  get isRunning(): boolean {
    return this.#handle !== undefined;
  }

  start(callback: TickCallback): void {
    if (this.#handle !== undefined) {
      return;
    }
    this.#handle = setInterval(callback, this.#intervalMs);
  }

  stop(): void {
    if (this.#handle === undefined) {
      return;
    }
    clearInterval(this.#handle);
    this.#handle = undefined;
  }
}

/** Ticker fired explicitly by the caller. Counterpart to {@link ManualClock}. */
export class ManualTicker implements Ticker {
  #callback: TickCallback | undefined;

  get isRunning(): boolean {
    return this.#callback !== undefined;
  }

  start(callback: TickCallback): void {
    if (this.#callback !== undefined) {
      return;
    }
    this.#callback = callback;
  }

  stop(): void {
    this.#callback = undefined;
  }

  /** Fires one tick, if started. */
  tick(): void {
    this.#callback?.();
  }
}
