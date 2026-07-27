/**
 * Reading and writing projects.
 *
 * Four steps, kept separate on purpose so each can be tested and reasoned about alone:
 *
 * 1. {@link migrateToCurrent} brings an older file up to the current shape.
 * 2. {@link validateProject} checks that shape and reports the exact path of anything
 *    wrong.
 * 3. {@link loadProject} applies a validated file to a {@link Studio}.
 * 4. {@link serializeProject} goes the other way.
 *
 * Migration before validation means the validator only ever describes one shape.
 * Validation before application means a bad file is refused *before* any state is
 * touched, so a failed load cannot leave a half-built project behind.
 */

import { beats, MAX_BPM, midiNote, MIN_BPM } from '@/core';
import { effectRegistry, instrumentRegistry } from '@/engine';
import { Pattern } from '@/sequencer';
import type { Studio } from '@/Studio';

import { migrateToCurrent } from './migrations';
import {
  PROJECT_FORMAT,
  PROJECT_VERSION,
  type EffectFile,
  type PatternFile,
  type ProjectFile,
  type StepFile,
  type TrackFile,
} from './schema';
import {
  asArray,
  asBoolean,
  asNumber,
  asNumberMap,
  asRecord,
  asString,
  child,
  index,
  invalid,
  withDefault,
} from './validate';

/* -------------------------------------------------------------------------- */
/* Writing                                                                    */
/* -------------------------------------------------------------------------- */

/** Captures a studio's current state as a plain, JSON-safe object. */
export function serializeProject(studio: Studio): ProjectFile {
  const loop = studio.transport.loop;

  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: studio.name,
    tempo: studio.transport.bpm,
    timeSignature: { ...studio.transport.timeSignature },
    loop: loop ? { start: loop.start, end: loop.end } : null,
    masterVolumeDb: studio.engine.masterVolumeDb,
    tracks: studio.engine.tracks.map(
      (track): TrackFile => ({
        id: track.id,
        name: track.name,
        instrumentId: track.instrument.definitionId,
        parameters: track.instrument.parameters.snapshot(),
        volumeDb: track.volumeDb,
        pan: track.pan,
        muted: track.muted,
        // Order is musically significant — distortion into reverb is not the same
        // as reverb into distortion — so the chain order is part of the document.
        effects: track.effects.effects.map(
          (effect): EffectFile => ({
            id: effect.id,
            effectId: effect.definitionId,
            parameters: effect.parameters.snapshot(),
          }),
        ),
      }),
    ),
    patterns: studio.patterns.map(
      (pattern): PatternFile => ({
        id: pattern.id,
        name: pattern.name,
        trackId: pattern.trackId,
        lengthBeats: pattern.lengthBeats,
        stepsPerBeat: pattern.stepsPerBeat,
        enabled: pattern.enabled,
        steps: pattern.steps.map((step) =>
          step ? { pitch: step.pitch, velocity: step.velocity, length: step.length } : null,
        ),
      }),
    ),
  };
}

/** Serialises a studio to JSON text. Indented by default, for readable diffs. */
export function stringifyProject(studio: Studio, pretty = true): string {
  return JSON.stringify(serializeProject(studio), null, pretty ? 2 : 0);
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                    */
/* -------------------------------------------------------------------------- */

/** Validates an already-migrated project. Throws `ProjectValidationError` on failure. */
export function validateProject(raw: unknown): ProjectFile {
  const root = asRecord(raw, '');

  const format = asString(root.format, 'format');
  if (format !== PROJECT_FORMAT) {
    // Checked before anything else: a wrong file type should be diagnosed as such
    // rather than reported as fifty missing fields.
    return invalid('format', `expected "${PROJECT_FORMAT}", received "${format}"`);
  }

  return {
    format: PROJECT_FORMAT,
    version: asNumber(root.version, 'version', { integer: true, min: 1 }),
    name: withDefault(root.name, 'Untitled', (value) => asString(value, 'name')),
    tempo: asNumber(root.tempo, 'tempo', { min: MIN_BPM, max: MAX_BPM }),
    timeSignature: readTimeSignature(root.timeSignature),
    loop: readLoop(root.loop),
    masterVolumeDb: withDefault(root.masterVolumeDb, 0, (value) =>
      asNumber(value, 'masterVolumeDb', { min: -60, max: 6 }),
    ),
    tracks: asArray(root.tracks, 'tracks').map((entry, position) =>
      readTrack(entry, index('tracks', position)),
    ),
    patterns: asArray(root.patterns, 'patterns').map((entry, position) =>
      readPattern(entry, index('patterns', position)),
    ),
  };
}

/** Denominators the transport supports. Validation must agree with the runtime. */
const SUPPORTED_DENOMINATORS = [1, 2, 4, 8, 16, 32];

function readTimeSignature(raw: unknown): ProjectFile['timeSignature'] {
  return withDefault(raw, { numerator: 4, denominator: 4 }, (value) => {
    const record = asRecord(value, 'timeSignature');
    const denominator = asNumber(record.denominator, 'timeSignature.denominator', {
      integer: true,
      min: 1,
      max: 32,
    });

    // Rejected here rather than at apply time: the validator's job is to guarantee that
    // a file which passes can actually be loaded, so any gap between the two would let
    // a load fail after the studio had already been cleared.
    if (!SUPPORTED_DENOMINATORS.includes(denominator)) {
      return invalid(
        'timeSignature.denominator',
        `expected one of ${SUPPORTED_DENOMINATORS.join(', ')}, received ${denominator}`,
      );
    }

    return {
      numerator: asNumber(record.numerator, 'timeSignature.numerator', {
        integer: true,
        min: 1,
        max: 32,
      }),
      denominator,
    };
  });
}

function readLoop(raw: unknown): ProjectFile['loop'] {
  if (raw === undefined || raw === null) {
    return null;
  }
  const record = asRecord(raw, 'loop');
  const start = asNumber(record.start, 'loop.start', { min: 0 });
  const end = asNumber(record.end, 'loop.end', { min: 0 });

  if (end <= start) {
    return invalid('loop.end', `must exceed loop.start (${start}), received ${end}`);
  }
  return { start, end };
}

function readTrack(raw: unknown, path: string): TrackFile {
  const record = asRecord(raw, path);
  const id = asString(record.id, child(path, 'id'));

  return {
    id,
    name: withDefault(record.name, id, (value) => asString(value, child(path, 'name'))),
    instrumentId: asString(record.instrumentId, child(path, 'instrumentId')),
    parameters: withDefault(record.parameters, {}, (value) =>
      asNumberMap(value, child(path, 'parameters')),
    ),
    volumeDb: withDefault(record.volumeDb, 0, (value) =>
      asNumber(value, child(path, 'volumeDb'), { min: -60, max: 6 }),
    ),
    pan: withDefault(record.pan, 0, (value) =>
      asNumber(value, child(path, 'pan'), { min: -1, max: 1 }),
    ),
    muted: withDefault(record.muted, false, (value) => asBoolean(value, child(path, 'muted'))),
    effects: withDefault(record.effects, [], (value) =>
      asArray(value, child(path, 'effects')).map((entry, position) =>
        readEffect(entry, index(child(path, 'effects'), position)),
      ),
    ),
  };
}

function readEffect(raw: unknown, path: string): EffectFile {
  const record = asRecord(raw, path);
  const effectId = asString(record.effectId, child(path, 'effectId'));

  return {
    id: withDefault(record.id, effectId, (value) => asString(value, child(path, 'id'))),
    effectId,
    parameters: withDefault(record.parameters, {}, (value) =>
      asNumberMap(value, child(path, 'parameters')),
    ),
  };
}

function readPattern(raw: unknown, path: string): PatternFile {
  const record = asRecord(raw, path);
  const id = asString(record.id, child(path, 'id'));
  const lengthBeats = asNumber(record.lengthBeats, child(path, 'lengthBeats'), { min: 0.25 });
  const stepsPerBeat = asNumber(record.stepsPerBeat, child(path, 'stepsPerBeat'), {
    integer: true,
    min: 1,
    max: 32,
  });

  const stepsPath = child(path, 'steps');
  const steps = asArray(record.steps, stepsPath).map((entry, position) =>
    entry === null || entry === undefined ? null : readStep(entry, index(stepsPath, position)),
  );

  // The grid and the step array have to agree, or the pattern would silently lose
  // notes off its end or grow silent steps at the front.
  const expected = Math.round(lengthBeats * stepsPerBeat);
  if (steps.length !== expected) {
    return invalid(
      stepsPath,
      `expected ${expected} steps for ${lengthBeats} beats at ${stepsPerBeat} per beat, ` +
        `received ${steps.length}`,
    );
  }

  return {
    id,
    name: withDefault(record.name, id, (value) => asString(value, child(path, 'name'))),
    trackId: asString(record.trackId, child(path, 'trackId')),
    lengthBeats,
    stepsPerBeat,
    enabled: withDefault(record.enabled, true, (value) => asBoolean(value, child(path, 'enabled'))),
    steps,
  };
}

function readStep(raw: unknown, path: string): StepFile {
  const record = asRecord(raw, path);
  return {
    pitch: asNumber(record.pitch, child(path, 'pitch'), { min: 0, max: 127 }),
    velocity: asNumber(record.velocity, child(path, 'velocity'), { min: 0, max: 1 }),
    length: withDefault(record.length, 1, (value) =>
      asNumber(value, child(path, 'length'), { integer: true, min: 1 }),
    ),
  };
}

/** Migrates then validates raw parsed JSON. The normal entry point for reading. */
export function readProjectFile(raw: unknown): ProjectFile {
  return validateProject(migrateToCurrent(asRecord(raw, '')));
}

/** Parses JSON text into a validated project. */
export function parseProject(json: string): ProjectFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    return invalid('', `not valid JSON (${error instanceof Error ? error.message : 'unknown'})`);
  }
  return readProjectFile(parsed);
}

/* -------------------------------------------------------------------------- */
/* Applying                                                                   */
/* -------------------------------------------------------------------------- */

export interface LoadOptions {
  /**
   * Skip tracks and effects whose module is not registered, instead of failing.
   *
   * Off by default: a project referencing a module this build does not have cannot be
   * reproduced, and silently opening a different-sounding version of someone's work is
   * worse than refusing. Lenient mode exists for the case where recovering most of a
   * project is genuinely preferable — reported through {@link LoadReport.warnings} so
   * the loss is never invisible.
   */
  readonly lenient?: boolean;
}

export interface LoadReport {
  readonly name: string;
  readonly trackCount: number;
  readonly patternCount: number;
  /** Anything skipped in lenient mode. Empty on a clean load. */
  readonly warnings: readonly string[];
}

/**
 * Applies a validated project to `studio`, replacing its contents.
 *
 * The studio is cleared first, so loading is a replacement rather than a merge.
 */
export function loadProject(
  studio: Studio,
  file: ProjectFile,
  options: LoadOptions = {},
): LoadReport {
  const lenient = options.lenient ?? false;
  const warnings: string[] = [];

  studio.clear();
  studio.name = file.name;
  studio.transport.setBpm(file.tempo);
  studio.transport.setTimeSignature(file.timeSignature);
  studio.transport.setLoop(
    file.loop ? { start: beats(file.loop.start), end: beats(file.loop.end) } : undefined,
  );
  studio.engine.setMasterVolumeDb(file.masterVolumeDb);

  const loadedTrackIds = new Set<string>();

  for (const track of file.tracks) {
    if (!instrumentRegistry.has(track.instrumentId)) {
      if (!lenient) {
        throw new Error(
          `Project references unknown instrument "${track.instrumentId}" on track ` +
            `"${track.id}". Registered: ${instrumentRegistry.ids().join(', ') || '(none)'}`,
        );
      }
      warnings.push(`Skipped track "${track.id}": unknown instrument "${track.instrumentId}"`);
      continue;
    }

    studio.createTrack({
      id: track.id,
      instrumentId: track.instrumentId,
      name: track.name,
      values: track.parameters,
      volumeDb: track.volumeDb,
      pan: track.pan,
      muted: track.muted,
    });
    loadedTrackIds.add(track.id);

    for (const effect of track.effects) {
      if (!effectRegistry.has(effect.effectId)) {
        if (!lenient) {
          throw new Error(
            `Project references unknown effect "${effect.effectId}" on track "${track.id}". ` +
              `Registered: ${effectRegistry.ids().join(', ') || '(none)'}`,
          );
        }
        warnings.push(`Skipped effect "${effect.effectId}" on track "${track.id}"`);
        continue;
      }
      studio.engine.addEffect(track.id, effect.effectId, {
        id: effect.id,
        values: effect.parameters,
      });
    }
  }

  for (const patternFile of file.patterns) {
    // A pattern addressing a skipped track is kept rather than discarded: the notes are
    // still the user's work, and the engine reports them as dropped instead of
    // crashing. Discarding them would turn a missing module into lost music.
    if (!loadedTrackIds.has(patternFile.trackId)) {
      warnings.push(
        `Pattern "${patternFile.id}" addresses track "${patternFile.trackId}", which was not loaded`,
      );
    }
    studio.addPattern(patternToRuntime(patternFile));
  }

  studio.events.emit('studio:loaded', { name: file.name });

  return {
    name: file.name,
    trackCount: loadedTrackIds.size,
    patternCount: file.patterns.length,
    warnings,
  };
}

/** Builds a runtime {@link Pattern} from its serialised form. */
export function patternToRuntime(file: PatternFile): Pattern {
  const pattern = new Pattern({
    id: file.id,
    trackId: file.trackId,
    name: file.name,
    lengthBeats: file.lengthBeats,
    stepsPerBeat: file.stepsPerBeat,
    enabled: file.enabled,
  });

  file.steps.forEach((step, position) => {
    if (step) {
      pattern.setStep(position, {
        pitch: midiNote(step.pitch),
        velocity: step.velocity,
        length: step.length,
      });
    }
  });

  return pattern;
}
