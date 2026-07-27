/**
 * The on-disk project format.
 *
 * These types describe *serialised* state, and they are deliberately separate from
 * the runtime classes. It is tempting to serialise `Pattern` and `Track` directly,
 * but that couples the file format to internal structure: every refactor then either
 * breaks existing files or has to be abandoned. Keeping a distinct, dull,
 * plain-data schema means the runtime can be reorganised freely as long as the two
 * mapping functions in `project.ts` are updated.
 *
 * Everything here is plain JSON — no dates, no class instances, no `undefined`.
 * Module parameters are stored as flat `Record<string, number>` maps because
 * parameters are self-describing (see `engine/parameters.ts`), so the format needs no
 * knowledge of any specific module and gains no new fields when a module is added.
 */

/** Discriminator, so a wrong file type is diagnosed instead of half-parsed. */
export const PROJECT_FORMAT = 'modulab-project';

/**
 * Current format version.
 *
 * Incremented whenever the shape changes in a way older readers cannot handle. Every
 * earlier version must have a migration in `migrations.ts`; see the note there on
 * why old versions are migrated rather than supported in the reader.
 */
export const PROJECT_VERSION = 2;

/** A single step of a stored pattern. */
export interface StepFile {
  readonly pitch: number;
  readonly velocity: number;
  readonly length: number;
}

export interface PatternFile {
  readonly id: string;
  readonly name: string;
  /** Instrument track these notes address. */
  readonly trackId: string;
  readonly lengthBeats: number;
  readonly stepsPerBeat: number;
  readonly enabled: boolean;
  /** One entry per step; `null` for a silent step. */
  readonly steps: readonly (StepFile | null)[];
}

export interface EffectFile {
  /** Instance id, unique within the project. */
  readonly id: string;
  /** Registered {@link EffectDefinition} id. */
  readonly effectId: string;
  readonly parameters: Record<string, number>;
}

export interface TrackFile {
  readonly id: string;
  readonly name: string;
  /** Registered {@link InstrumentDefinition} id. */
  readonly instrumentId: string;
  readonly parameters: Record<string, number>;
  readonly volumeDb: number;
  readonly pan: number;
  readonly muted: boolean;
  /** Effects in signal order. Order is musically significant, so it is preserved. */
  readonly effects: readonly EffectFile[];
}

export interface TimeSignatureFile {
  readonly numerator: number;
  readonly denominator: number;
}

export interface LoopFile {
  readonly start: number;
  readonly end: number;
}

export interface ProjectFile {
  readonly format: typeof PROJECT_FORMAT;
  readonly version: number;
  readonly name: string;
  readonly tempo: number;
  readonly timeSignature: TimeSignatureFile;
  /** `null` rather than absent, so the field is always present in written files. */
  readonly loop: LoopFile | null;
  readonly masterVolumeDb: number;
  readonly tracks: readonly TrackFile[];
  readonly patterns: readonly PatternFile[];
}
