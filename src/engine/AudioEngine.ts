/**
 * The audio engine: owns the graph, the tracks and the master bus.
 *
 * This is the composition root of the audio layer. It is the only place that
 * knows about the `AudioContext`, the registries and the scheduler at the same
 * time — everything below it (instruments, effects, tracks) receives exactly what
 * it needs and nothing more. Keeping that knowledge in one class is what allows
 * the pieces underneath to be unit-tested in isolation.
 *
 * Master bus: `tracks -> master gain -> limiter -> destination`. The limiter is
 * not a creative effect, it is protection. Summing several tracks routinely
 * exceeds full scale, and Web Audio's response to that is hard clipping — the
 * harshest sound a digital system can make. A limiter costs one node and makes
 * overload sound merely loud instead of broken.
 */

import {
  clamp,
  EventBus,
  seconds,
  type Scheduler,
  type Seconds,
  type Unsubscribe,
} from '@/core';

import { AudioContextClock } from './AudioClock';
import { dbToGain, setParamSmooth } from './audio-utils';
import type { ParameterValues } from './parameters';
import { Track } from './Track';
import {
  effectRegistry,
  instrumentRegistry,
  type Effect,
  type ModuleContext,
  type ModuleOptions,
} from './types';

/** Master level bounds, in dB. */
export const MIN_MASTER_DB = -60;
export const MAX_MASTER_DB = 6;

export interface AudioEngineEvents extends Record<string, unknown> {
  'engine:trackAdded': { trackId: string };
  'engine:trackRemoved': { trackId: string };
  /** A scheduled note addressed a track that does not exist. */
  'engine:noteDropped': { trackId: string };
  'engine:masterVolume': { db: number };
}

export interface AudioEngineOptions {
  /**
   * The context to build into.
   *
   * Injected rather than constructed so the engine can run against an
   * `OfflineAudioContext` for rendering, or a stub in tests.
   */
  readonly context: BaseAudioContext;
  readonly masterVolumeDb?: number;
}

export interface CreateTrackOptions {
  readonly id: string;
  /** Id of a registered {@link InstrumentDefinition}. */
  readonly instrumentId: string;
  readonly name?: string;
  /** Initial instrument parameter values, e.g. from a saved project. */
  readonly values?: ParameterValues;
  readonly volumeDb?: number;
  readonly pan?: number;
  readonly muted?: boolean;
}

export class AudioEngine {
  readonly events = new EventBus<AudioEngineEvents>();

  readonly context: BaseAudioContext;
  readonly clock: AudioContextClock;

  /** Summing bus every track connects to. */
  readonly master: GainNode;

  /** Overload protection between the master bus and the output. */
  readonly limiter: DynamicsCompressorNode;

  readonly #tracks = new Map<string, Track>();
  readonly #soloed = new Set<string>();
  readonly #moduleContext: ModuleContext;

  #masterVolumeDb: number;
  #effectSerial = 0;
  #disposed = false;

  constructor(options: AudioEngineOptions) {
    this.context = options.context;
    this.clock = new AudioContextClock(options.context);
    this.#masterVolumeDb = clamp(options.masterVolumeDb ?? 0, MIN_MASTER_DB, MAX_MASTER_DB);

    this.master = options.context.createGain();
    this.master.gain.value = dbToGain(this.#masterVolumeDb);

    this.limiter = options.context.createDynamicsCompressor();
    // A hard knee at a high ratio just below full scale: transparent until the
    // mix would have clipped, then firmly in control.
    this.limiter.threshold.value = -3;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.25;

    this.master.connect(this.limiter);
    this.limiter.connect(options.context.destination);

    this.#moduleContext = {
      context: options.context,
      now: () => seconds(options.context.currentTime),
    };
  }

  /** What modules are handed at construction. Exposed for host-built modules. */
  get moduleContext(): ModuleContext {
    return this.#moduleContext;
  }

  get tracks(): readonly Track[] {
    return [...this.#tracks.values()];
  }

  get masterVolumeDb(): number {
    return this.#masterVolumeDb;
  }

  /** Ids of soloed tracks. Empty means "no solo active". */
  get soloedTrackIds(): readonly string[] {
    return [...this.#soloed];
  }

  get currentTime(): Seconds {
    return this.clock.now;
  }

  getTrack(id: string): Track | undefined {
    return this.#tracks.get(id);
  }

  /** Looks up a track, throwing a diagnostic listing known ids when absent. */
  requireTrack(id: string): Track {
    const track = this.#tracks.get(id);
    if (!track) {
      throw new Error(
        `Unknown track "${id}". Existing: ${[...this.#tracks.keys()].join(', ') || '(none)'}`,
      );
    }
    return track;
  }

  /**
   * Builds a track with an instrument from the registry and connects it to the
   * master bus.
   */
  createTrack(options: CreateTrackOptions): Track {
    this.#assertLive();
    if (this.#tracks.has(options.id)) {
      throw new Error(`Track "${options.id}" already exists`);
    }

    const definition = instrumentRegistry.require(options.instrumentId);
    const instrument = definition.create(
      this.#moduleContext,
      moduleOptions(`${options.id}:instrument`, options.values),
    );

    const track = new Track({
      id: options.id,
      name: options.name ?? options.id,
      instrument,
      context: this.context,
      volumeDb: options.volumeDb ?? 0,
      pan: options.pan ?? 0,
      muted: options.muted ?? false,
    });

    track.output.connect(this.master);
    this.#tracks.set(track.id, track);
    this.#applySolo();
    this.events.emit('engine:trackAdded', { trackId: track.id });
    return track;
  }

  /** Removes and disposes a track. Returns whether it existed. */
  removeTrack(id: string): boolean {
    const track = this.#tracks.get(id);
    if (!track) {
      return false;
    }

    this.#tracks.delete(id);
    this.#soloed.delete(id);
    track.dispose();
    this.#applySolo();
    this.events.emit('engine:trackRemoved', { trackId: id });
    return true;
  }

  /**
   * Creates an effect from the registry and inserts it into a track's chain.
   *
   * Instance ids are generated from a counter, so they are unique and stable
   * within a session without needing randomness.
   */
  addEffect(
    trackId: string,
    effectId: string,
    options: { readonly id?: string; readonly values?: ParameterValues; readonly index?: number } = {},
  ): Effect {
    this.#assertLive();
    const track = this.requireTrack(trackId);
    const definition = effectRegistry.require(effectId);
    const instanceId = options.id ?? `${trackId}:${effectId}:${this.#effectSerial++}`;

    const effect = definition.create(this.#moduleContext, moduleOptions(instanceId, options.values));
    track.addEffect(effect, options.index);
    return effect;
  }

  /** Marks a track soloed or not, then re-derives suppression for all tracks. */
  setSolo(trackId: string, soloed: boolean): void {
    this.requireTrack(trackId);
    if (soloed) {
      this.#soloed.add(trackId);
    } else {
      this.#soloed.delete(trackId);
    }
    this.#applySolo();
  }

  clearSolo(): void {
    this.#soloed.clear();
    this.#applySolo();
  }

  setMasterVolumeDb(db: number): void {
    this.#masterVolumeDb = clamp(db, MIN_MASTER_DB, MAX_MASTER_DB);
    const gain = this.#masterVolumeDb <= MIN_MASTER_DB ? 0 : dbToGain(this.#masterVolumeDb);
    setParamSmooth(this.master.gain, gain, this.clock.now);
    this.events.emit('engine:masterVolume', { db: this.#masterVolumeDb });
  }

  /**
   * Routes scheduled notes to their tracks.
   *
   * This single subscription is the entire link between the sequencer and the
   * audio graph. Notes for a track that has been deleted are reported rather than
   * thrown: a project edited while playing will legitimately produce a few, and
   * an exception here would be raised inside the scheduler's dispatch loop.
   */
  connectScheduler(scheduler: Scheduler): Unsubscribe {
    return scheduler.events.on('scheduler:note', (note) => {
      const track = this.#tracks.get(note.trackId);
      if (!track) {
        this.events.emit('engine:noteDropped', { trackId: note.trackId });
        return;
      }
      track.play(note);
    });
  }

  /** Silences every track. Used on stop and on panic. */
  allNotesOff(when: Seconds = this.clock.now): void {
    for (const track of this.#tracks.values()) {
      track.allNotesOff(when);
    }
  }

  /**
   * Resumes a suspended context.
   *
   * Browsers start an `AudioContext` suspended until a user gesture, so this must
   * be called from a click or key handler — otherwise the graph runs but produces
   * no sound, with no error to explain why.
   */
  async resume(): Promise<void> {
    const resumable = this.context as BaseAudioContext & { resume?: () => Promise<void> };
    if (typeof resumable.resume === 'function') {
      await resumable.resume();
    }
  }

  async suspend(): Promise<void> {
    const suspendable = this.context as BaseAudioContext & { suspend?: () => Promise<void> };
    if (typeof suspendable.suspend === 'function') {
      await suspendable.suspend();
    }
  }

  /** Tears down every track and the master bus. Safe to call twice. */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;

    for (const track of this.#tracks.values()) {
      track.dispose();
    }
    this.#tracks.clear();
    this.#soloed.clear();
    this.master.disconnect();
    this.limiter.disconnect();
    this.events.clear();
  }

  /**
   * Derives each track's suppression from the solo set.
   *
   * Solo is expressed as suppression of *other* tracks rather than as a property
   * of the soloed one, so an arbitrary number of tracks can be soloed together and
   * un-soloing the last one restores everything automatically.
   */
  #applySolo(): void {
    const soloActive = this.#soloed.size > 0;
    for (const track of this.#tracks.values()) {
      track.setSuppressed(soloActive && !this.#soloed.has(track.id));
    }
  }

  #assertLive(): void {
    if (this.#disposed) {
      throw new Error('This AudioEngine has been disposed');
    }
  }
}

/**
 * Builds {@link ModuleOptions} without an explicit `undefined` value.
 *
 * `exactOptionalPropertyTypes` distinguishes an absent property from one set to
 * `undefined`, which is the desired strictness — this keeps the call sites tidy.
 */
function moduleOptions(id: string, values: ParameterValues | undefined): ModuleOptions {
  return values === undefined ? { id } : { id, values };
}
