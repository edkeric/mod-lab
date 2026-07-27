/**
 * The composition root: transport, scheduler, engine and patterns in one place.
 *
 * Every layer below this one is deliberately ignorant of the others. The scheduler
 * knows nothing about audio; the engine knows nothing about patterns; a pattern knows
 * nothing about tempo. That independence is what makes them testable in isolation, and
 * it has to be paid for somewhere — here, by a single class that holds the wiring.
 *
 * Keeping the wiring in *one* place is the point. When the connections are spread
 * across the modules they connect, "who calls whose stop method" becomes something you
 * can only answer by reading everything. Here it is a dozen lines in the constructor.
 *
 * The `AudioContext` and the `Ticker` are both injected, so a test can drive an entire
 * studio with a fake context and a hand-fired ticker — no audio hardware, no waiting.
 */

import {
  EventBus,
  IntervalTicker,
  Scheduler,
  Transport,
  type NoteSource,
  type Seconds,
  type Ticker,
  type Unsubscribe,
} from '@/core';
import { AudioEngine, type CreateTrackOptions } from '@/engine';
import { Pattern, type PatternOptions } from '@/sequencer';

export interface StudioOptions {
  /** Injected rather than constructed; see the note on the class. */
  readonly context: BaseAudioContext;
  /** Defaults to a 25 ms interval ticker. Tests pass a manual one. */
  readonly ticker?: Ticker;
  readonly name?: string;
  readonly bpm?: number;
  /** Scheduling horizon in seconds. Must exceed the ticker interval. */
  readonly lookahead?: number;
}

export interface StudioEvents extends Record<string, unknown> {
  'studio:sourceAdded': { sourceId: string };
  'studio:sourceRemoved': { sourceId: string };
  'studio:loaded': { name: string };
}

export class Studio {
  readonly events = new EventBus<StudioEvents>();

  readonly engine: AudioEngine;
  readonly transport: Transport;
  readonly scheduler: Scheduler;

  name: string;

  /** Stored patterns, by id. Generative sources live in `#sources` only. */
  readonly #patterns = new Map<string, Pattern>();

  /** Every registered note source, with the disposer that removes it. */
  readonly #sources = new Map<string, Unsubscribe>();

  readonly #teardown: Unsubscribe[] = [];

  #disposed = false;

  constructor(options: StudioOptions) {
    this.name = options.name ?? 'Untitled';

    this.engine = new AudioEngine({ context: options.context });

    // The transport reads the *audio* clock, not the system clock: it is the only
    // timeline the hardware schedules against.
    this.transport = new Transport({ clock: this.engine.clock, bpm: options.bpm ?? 120 });

    this.scheduler = new Scheduler({
      clock: this.engine.clock,
      ticker: options.ticker ?? new IntervalTicker(25),
      transport: this.transport,
      ...(options.lookahead === undefined ? {} : { lookahead: options.lookahead }),
    });

    this.#teardown.push(this.engine.connectScheduler(this.scheduler));

    // Stopping must silence voices that are already scheduled. Without this, a note
    // with a long release keeps sounding after the stop button, which reads as the
    // transport being broken.
    this.#teardown.push(
      this.transport.events.on('transport:stop', () => {
        this.engine.allNotesOff();
      }),
    );
  }

  get patterns(): readonly Pattern[] {
    return [...this.#patterns.values()];
  }

  /** Ids of every registered note source, patterns and generative alike. */
  get sourceIds(): readonly string[] {
    return [...this.#sources.keys()];
  }

  get isPlaying(): boolean {
    return this.transport.isPlaying;
  }

  get currentTime(): Seconds {
    return this.engine.clock.now;
  }

  getPattern(id: string): Pattern | undefined {
    return this.#patterns.get(id);
  }

  /** Creates a mixer track with an instrument from the registry. */
  createTrack(options: CreateTrackOptions): ReturnType<AudioEngine['createTrack']> {
    return this.engine.createTrack(options);
  }

  /** Builds a pattern, registers it as a note source, and returns it. */
  createPattern(options: PatternOptions): Pattern {
    const pattern = new Pattern(options);
    this.addPattern(pattern);
    return pattern;
  }

  /** Registers an existing pattern. Replaces one already stored under its id. */
  addPattern(pattern: Pattern): void {
    this.#patterns.set(pattern.id, pattern);
    this.addSource(pattern);
  }

  /**
   * Registers any note source — a pattern, an arpeggiator, or something a host
   * application wrote.
   *
   * The scheduler is the only consumer, and it works purely against the interface, so
   * nothing here needs to know which kind it received.
   */
  addSource(source: NoteSource): Unsubscribe {
    this.#sources.get(source.id)?.();

    const remove = this.scheduler.addSource(source);
    this.#sources.set(source.id, remove);
    this.events.emit('studio:sourceAdded', { sourceId: source.id });

    return () => {
      this.removeSource(source.id);
    };
  }

  /** Unregisters a source by id. Returns whether one was removed. */
  removeSource(id: string): boolean {
    const remove = this.#sources.get(id);
    if (!remove) {
      return false;
    }
    remove();
    this.#sources.delete(id);
    this.#patterns.delete(id);
    this.events.emit('studio:sourceRemoved', { sourceId: id });
    return true;
  }

  /**
   * Starts playback.
   *
   * `resume()` is awaited first because browsers start an `AudioContext` suspended
   * until a user gesture. Skipping it leaves the graph running silently with nothing to
   * indicate why — so this must be called from a click or key handler.
   */
  async play(): Promise<void> {
    this.#assertLive();
    await this.engine.resume();
    this.scheduler.start();
    this.transport.start();
  }

  /** Halts playback, retaining the position. Scheduled notes play out. */
  pause(): void {
    this.transport.pause();
    this.scheduler.stop();
  }

  /** Halts playback, returns to the start, and silences sounding voices. */
  stop(): void {
    this.transport.stop();
    this.scheduler.stop();
  }

  /** Immediately silences everything, whatever the transport is doing. */
  panic(): void {
    this.engine.allNotesOff();
  }

  /** Removes every track and source, leaving an empty studio ready for a load. */
  clear(): void {
    for (const id of [...this.#sources.keys()]) {
      this.removeSource(id);
    }
    for (const track of this.engine.tracks) {
      this.engine.removeTrack(track.id);
    }
    this.transport.stop();
    this.transport.setLoop(undefined);
  }

  /** Tears down the whole studio. Safe to call twice. */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;

    this.stop();
    for (const unsubscribe of this.#teardown) {
      unsubscribe();
    }
    this.#teardown.length = 0;

    this.scheduler.dispose();
    this.engine.dispose();
    this.#patterns.clear();
    this.#sources.clear();
    this.events.clear();
  }

  #assertLive(): void {
    if (this.#disposed) {
      throw new Error('This Studio has been disposed');
    }
  }
}
