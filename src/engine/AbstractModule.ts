/**
 * Base classes that absorb the boilerplate every module would otherwise repeat.
 *
 * Each concrete instrument and effect would need the same six things: build a
 * {@link ParameterSet} from its descriptors, apply initial values from a saved
 * project, subscribe to parameter changes and push them into `AudioParam`s,
 * expose stable input/output nodes, tear all of it down on dispose, and be safe
 * against a double dispose. Repeating that per module is where inconsistencies
 * creep in — one module forgetting to unsubscribe, another applying initial
 * values before its nodes exist.
 *
 * So it lives here once. A concrete module implements only the part that is
 * actually specific to it: how to build its graph, and what to do when a
 * parameter changes.
 */

import { seconds, type ScheduledNote, type Seconds, type Unsubscribe } from '@/core';

import { ParameterSet, type ParameterDescriptor } from './parameters';
import type { Effect, Instrument, ModuleContext, ModuleOptions } from './types';
import { VoicePool, type Voice } from './VoicePool';

/** Shared plumbing for both module kinds. */
abstract class AbstractModule {
  readonly id: string;
  readonly definitionId: string;
  readonly parameters: ParameterSet;

  protected readonly context: BaseAudioContext;

  readonly #unsubscribe: Unsubscribe;
  #disposed = false;

  protected constructor(
    definitionId: string,
    moduleContext: ModuleContext,
    options: ModuleOptions,
    descriptors: readonly ParameterDescriptor[],
  ) {
    this.definitionId = definitionId;
    this.id = options.id;
    this.context = moduleContext.context;
    // Values are applied by the ParameterSet constructor, but the change listener
    // is attached afterwards: the subclass's nodes do not exist yet at this point,
    // so pushing values into them now would fail. `applyInitialValues` does it once
    // the subclass has finished building.
    this.parameters = new ParameterSet(descriptors, options.values ?? {});

    this.#unsubscribe = this.parameters.events.on('parameter:change', ({ id, value }) => {
      if (!this.#disposed) {
        this.onParameterChange(id, value);
      }
    });
  }

  protected get disposed(): boolean {
    return this.#disposed;
  }

  /** Current time on the audio timeline. */
  protected now(): Seconds {
    return seconds(this.context.currentTime);
  }

  /**
   * Pushes every current parameter value into the audio graph.
   *
   * Called by the subclass at the end of its constructor, once its nodes exist.
   */
  protected applyInitialValues(): void {
    for (const descriptor of this.parameters.descriptors) {
      this.onParameterChange(descriptor.id, this.parameters.get(descriptor.id));
    }
  }

  /**
   * Reacts to a parameter change.
   *
   * Implementations should ramp rather than jump — see `setParamSmooth`.
   * Unrecognised ids must be ignored, not thrown: a parameter may be declared for
   * a variant of the module that this build does not implement.
   */
  protected abstract onParameterChange(id: string, value: number): void;

  /** Releases nodes owned by the subclass. */
  protected abstract releaseResources(): void;

  /** Tears the module down. Safe to call twice. */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#unsubscribe();
    this.parameters.events.clear();
    this.releaseResources();
  }
}

/**
 * Base class for effects.
 *
 * Provides the stable {@link input} and {@link output} nodes an
 * {@link EffectChain} requires, plus a wet/dry mix built from them. Almost every
 * effect wants that mix, and hand-rolling it per effect is how one of them ends up
 * with a dry path that is 3 dB loud.
 */
export abstract class AbstractEffect extends AbstractModule implements Effect {
  /** Stable entry point. */
  readonly input: GainNode;

  /** Stable exit point. */
  readonly output: GainNode;

  /** Dry (unprocessed) path. Connect nothing to this; it is wired for you. */
  protected readonly dry: GainNode;

  /** Wet (processed) path. Effects connect their processed signal into this. */
  protected readonly wet: GainNode;

  protected constructor(
    definitionId: string,
    moduleContext: ModuleContext,
    options: ModuleOptions,
    descriptors: readonly ParameterDescriptor[],
  ) {
    super(definitionId, moduleContext, options, descriptors);

    const { context } = moduleContext;
    this.input = context.createGain();
    this.output = context.createGain();
    this.dry = context.createGain();
    this.wet = context.createGain();

    this.input.connect(this.dry);
    this.dry.connect(this.output);
    this.wet.connect(this.output);
  }

  /**
   * Sets the wet/dry balance from a single `mix` value in [0, 1].
   *
   * Equal-power rather than linear crossfade: two uncorrelated signals at 0.5
   * linear gain sum to about −3 dB, so a linear mix has an audible dip in the
   * middle of its travel. Square roots keep perceived loudness constant.
   */
  protected setMix(mix: number, when: Seconds = this.now()): void {
    const clamped = Math.min(Math.max(mix, 0), 1);
    this.dry.gain.setTargetAtTime(Math.sqrt(1 - clamped), when, 0.01);
    this.wet.gain.setTargetAtTime(Math.sqrt(clamped), when, 0.01);
  }

  protected override releaseResources(): void {
    this.disconnectNodes();
    this.input.disconnect();
    this.output.disconnect();
    this.dry.disconnect();
    this.wet.disconnect();
  }

  /** Disconnects nodes the concrete effect created. */
  protected abstract disconnectNodes(): void;
}

/**
 * Base class for polyphonic instruments.
 *
 * Owns the {@link VoicePool} and the note-to-voice lifecycle, so a concrete
 * instrument only has to describe how one voice is built. The generic parameter is
 * the instrument's own voice type, keeping the pool fully typed without the
 * instrument having to re-declare the allocation policy.
 */
export abstract class AbstractInstrument<TVoice extends Voice>
  extends AbstractModule
  implements Instrument
{
  /** Where the instrument's audio leaves it. */
  readonly output: GainNode;

  protected readonly voices: VoicePool<TVoice>;

  protected constructor(
    definitionId: string,
    moduleContext: ModuleContext,
    options: ModuleOptions,
    descriptors: readonly ParameterDescriptor[],
    maxVoices = 16,
  ) {
    super(definitionId, moduleContext, options, descriptors);
    this.output = moduleContext.context.createGain();
    this.voices = new VoicePool<TVoice>({ maxVoices });
  }

  /**
   * Allocates a voice and lets it sound.
   *
   * The reclamation instant is the note's end plus its release tail: reclaiming at
   * `endTime` would let a later note steal a slot whose release is still audible,
   * cutting the tail off.
   */
  play(note: ScheduledNote): void {
    if (this.disposed) {
      return;
    }
    const reclaimAt = seconds(note.endTime + this.releaseTail());
    this.voices.allocate(note.pitch, note.time, reclaimAt, () => this.createVoice(note));
  }

  allNotesOff(when: Seconds = this.now()): void {
    this.voices.killAll(when);
  }

  /** How long after `endTime` a voice remains audible, in seconds. */
  protected abstract releaseTail(): number;

  /** Builds and starts one voice for `note`. */
  protected abstract createVoice(note: ScheduledNote): TVoice;

  protected override releaseResources(): void {
    this.voices.killAll(this.now());
    this.voices.events.clear();
    this.output.disconnect();
  }
}
