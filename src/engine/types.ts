/**
 * The plugin contracts of the audio layer.
 *
 * An {@link Instrument} turns scheduled notes into sound; an {@link Effect}
 * transforms sound. Both are created by *definitions* held in a registry, which
 * is what makes the engine open to new modules without modification: the graph
 * builder, the UI and the save format all work against these interfaces and never
 * against a concrete synth.
 *
 * Note what an instrument is *not* given: no transport, no scheduler, no event
 * bus. It receives notes that already carry absolute timestamps and a context
 * from which to read the current time. That narrow surface is what keeps a module
 * implementable in a few dozen lines and testable without a running sequencer.
 */

import { Registry, type Registrable, type ScheduledNote, type Seconds } from '@/core';

import type { ParameterDescriptor, ParameterSet, ParameterValues } from './parameters';

/**
 * What a module is handed at construction time.
 *
 * Deliberately minimal — an `AudioContext` and a clock reading — so a module can
 * be built against a stub in tests.
 */
export interface ModuleContext {
  /** The audio context whose graph the module must build into. */
  readonly context: BaseAudioContext;
  /** Current time on the audio timeline. */
  now(): Seconds;
}

/** Construction options common to instruments and effects. */
export interface ModuleOptions {
  /** Instance id, unique within a project. Distinct from the definition id. */
  readonly id: string;
  /** Initial parameter values, e.g. from a saved project. */
  readonly values?: ParameterValues;
}

/** Common surface of every audio module instance. */
export interface AudioModule {
  /** Instance id. */
  readonly id: string;
  /** Id of the definition this instance was created from. */
  readonly definitionId: string;
  readonly parameters: ParameterSet;
  /** Releases audio nodes and listeners. Must be safe to call twice. */
  dispose(): void;
}

/**
 * A sound source driven by scheduled notes.
 *
 * `play` receives notes whose `time` and `endTime` are absolute instants, so an
 * implementation schedules against the hardware clock rather than reacting in
 * real time. That is what keeps timing sample-accurate.
 */
export interface Instrument extends AudioModule {
  /** Where the instrument's audio leaves it. Connected by the owning track. */
  readonly output: AudioNode;
  /** Schedules one note. Called once per note, ahead of when it must sound. */
  play(note: ScheduledNote): void;
  /**
   * Silences sounding voices at `when`.
   *
   * Needed on stop and on panic: notes may already be scheduled minutes into a
   * long release, and a stop button that leaves them ringing is a bug.
   */
  allNotesOff(when: Seconds): void;
}

/** A sound transformer, inserted into a track's chain. */
export interface Effect extends AudioModule {
  /** Where audio enters the effect. */
  readonly input: AudioNode;
  /** Where audio leaves the effect. */
  readonly output: AudioNode;
}

/** A factory for instruments, registered under a stable id. */
export interface InstrumentDefinition extends Registrable {
  readonly id: string;
  readonly name: string;
  /** Declared controls. Drives generic UI and serialisation. */
  readonly parameters: readonly ParameterDescriptor[];
  create(context: ModuleContext, options: ModuleOptions): Instrument;
}

/** A factory for effects, registered under a stable id. */
export interface EffectDefinition extends Registrable {
  readonly id: string;
  readonly name: string;
  readonly parameters: readonly ParameterDescriptor[];
  create(context: ModuleContext, options: ModuleOptions): Effect;
}

/**
 * Instrument types available to a project.
 *
 * Populated by `@/modules`. A host application can register its own before
 * loading a project and the loader will resolve it like any built-in.
 */
export const instrumentRegistry = new Registry<InstrumentDefinition>('instrument');

/** Effect types available to a project. Populated by `@/effects`. */
export const effectRegistry = new Registry<EffectDefinition>('effect');
