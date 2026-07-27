import { beforeEach, describe, expect, it } from 'vitest';

import { beats, ManualTicker, midiNote } from '@/core';
import { registerBuiltInEffects } from '@/effects';
import { Arpeggiator } from '@/sequencer';
import { registerBuiltInInstruments } from '@/modules';
import { Studio } from '@/Studio';
import {
  loadProject,
  parseProject,
  ProjectValidationError,
  PROJECT_FORMAT,
  PROJECT_VERSION,
  readProjectFile,
  serializeProject,
  stringifyProject,
  validateProject,
  type ProjectFile,
} from '@/io';

import { createTestContext } from '../support/FakeAudioContext';

registerBuiltInInstruments();
registerBuiltInEffects();

/** Builds a studio with a couple of tracks, effects and patterns. */
function populatedStudio(): Studio {
  const { context } = createTestContext();
  const studio = new Studio({ context, ticker: new ManualTicker(), name: 'Demo', bpm: 128 });

  studio.transport.setTimeSignature({ numerator: 6, denominator: 8 });
  studio.transport.setLoop({ start: beats(0), end: beats(8) });
  studio.engine.setMasterVolumeDb(-3);

  studio.createTrack({
    id: 'lead',
    instrumentId: 'polySynth',
    name: 'Lead',
    values: { cutoff: 900, sustain: 0.3 },
    volumeDb: -4,
    pan: -0.25,
  });
  studio.engine.addEffect('lead', 'delay', { id: 'lead-delay', values: { feedback: 0.6 } });
  studio.engine.addEffect('lead', 'reverb', { id: 'lead-verb' });

  studio.createTrack({ id: 'drums', instrumentId: 'drumKit', name: 'Drums', muted: true });

  const drums = studio.createPattern({
    id: 'beat',
    trackId: 'drums',
    name: 'Beat',
    lengthBeats: 4,
    stepsPerBeat: 4,
  });
  drums.setStep(0, { pitch: midiNote(36), velocity: 1, length: 1 });
  drums.setStep(4, { pitch: midiNote(38), velocity: 0.7, length: 2 });
  drums.setStep(10, { pitch: midiNote(42), velocity: 0.5, length: 1 });

  const bass = studio.createPattern({ id: 'bassline', trackId: 'lead', lengthBeats: 2 });
  bass.setStep(0, { pitch: midiNote(36), velocity: 0.8, length: 4 });
  bass.setEnabled(false);

  return studio;
}

/** A minimal valid file, as a base for validation tests. */
function minimalFile(): Record<string, unknown> {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: 'Minimal',
    tempo: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    loop: null,
    masterVolumeDb: 0,
    tracks: [],
    patterns: [],
  };
}

describe('serializeProject', () => {
  let studio: Studio;

  beforeEach(() => {
    studio = populatedStudio();
  });

  it('captures transport and master state', () => {
    const file = serializeProject(studio);

    expect(file.format).toBe(PROJECT_FORMAT);
    expect(file.version).toBe(PROJECT_VERSION);
    expect(file.name).toBe('Demo');
    expect(file.tempo).toBe(128);
    expect(file.timeSignature).toEqual({ numerator: 6, denominator: 8 });
    expect(file.loop).toEqual({ start: 0, end: 8 });
    expect(file.masterVolumeDb).toBe(-3);
  });

  it('captures tracks with their instrument parameters', () => {
    const file = serializeProject(studio);
    const lead = file.tracks.find((track) => track.id === 'lead');

    expect(lead?.instrumentId).toBe('polySynth');
    expect(lead?.name).toBe('Lead');
    expect(lead?.volumeDb).toBe(-4);
    expect(lead?.pan).toBeCloseTo(-0.25);
    expect(lead?.parameters.cutoff).toBe(900);
    expect(lead?.parameters.sustain).toBe(0.3);
  });

  it('preserves effect chain order, which is musically significant', () => {
    const file = serializeProject(studio);
    const lead = file.tracks.find((track) => track.id === 'lead');

    expect(lead?.effects.map((effect) => effect.effectId)).toEqual(['delay', 'reverb']);
    expect(lead?.effects[0]?.parameters.feedback).toBe(0.6);
  });

  it('captures patterns with silent steps as null', () => {
    const file = serializeProject(studio);
    const beat = file.patterns.find((pattern) => pattern.id === 'beat');

    expect(beat?.steps).toHaveLength(16);
    expect(beat?.steps[0]).toEqual({ pitch: 36, velocity: 1, length: 1 });
    expect(beat?.steps[1]).toBeNull();
    expect(beat?.steps[4]).toEqual({ pitch: 38, velocity: 0.7, length: 2 });
  });

  it('captures the per-pattern enable flag', () => {
    const file = serializeProject(studio);
    expect(file.patterns.find((pattern) => pattern.id === 'bassline')?.enabled).toBe(false);
  });

  it('produces JSON-safe output with no undefined', () => {
    const json = stringifyProject(studio);
    expect(json).not.toContain('undefined');
    expect(() => JSON.parse(json)).not.toThrow();
  });

  it('does not serialise generative sources, which are not stored note data', () => {
    // An arpeggiator computes its notes; there is nothing to write down. Persisting it
    // would need its own schema entry, which the format does not yet have.
    studio.addSource(new Arpeggiator({ id: 'arp', trackId: 'lead', notes: [midiNote(60)] }));
    const file = serializeProject(studio);

    expect(file.patterns.map((pattern) => pattern.id)).toEqual(['beat', 'bassline']);
  });
});

describe('round trip', () => {
  it('reloads into an identical project', () => {
    const original = populatedStudio();
    const json = stringifyProject(original);

    const { context } = createTestContext();
    const reloaded = new Studio({ context, ticker: new ManualTicker() });
    const report = loadProject(reloaded, parseProject(json));

    expect(report.warnings).toEqual([]);
    expect(report.trackCount).toBe(2);
    expect(report.patternCount).toBe(2);
    // The strongest available statement: writing what was read reproduces the file.
    expect(serializeProject(reloaded)).toEqual(serializeProject(original));
  });

  it('restores runtime behaviour, not just data', () => {
    const original = populatedStudio();
    const { context } = createTestContext();
    const reloaded = new Studio({ context, ticker: new ManualTicker() });
    loadProject(reloaded, parseProject(stringifyProject(original)));

    expect(reloaded.name).toBe('Demo');
    expect(reloaded.transport.bpm).toBe(128);
    expect(reloaded.transport.loop).toEqual({ start: 0, end: 8 });
    expect(reloaded.engine.requireTrack('drums').muted).toBe(true);
    expect(reloaded.engine.requireTrack('lead').instrument.parameters.get('cutoff')).toBe(900);
    expect(reloaded.engine.requireTrack('lead').effects.find('lead-delay')).toBeDefined();
    expect(reloaded.getPattern('beat')?.getStep(4)?.pitch).toBe(38);
    expect(reloaded.getPattern('bassline')?.enabled).toBe(false);
  });

  it('replaces rather than merges', () => {
    const studio = populatedStudio();
    loadProject(studio, validateProject(minimalFile()));

    expect(studio.engine.tracks).toEqual([]);
    expect(studio.patterns).toEqual([]);
    expect(studio.sourceIds).toEqual([]);
    expect(studio.transport.loop).toBeUndefined();
  });
});

describe('validation', () => {
  it('accepts a minimal file and fills in defaults', () => {
    const file = validateProject(minimalFile());
    expect(file.name).toBe('Minimal');
    expect(file.loop).toBeNull();
  });

  it('supplies defaults for absent optional fields', () => {
    const sparse = {
      format: PROJECT_FORMAT,
      version: PROJECT_VERSION,
      tempo: 100,
      tracks: [],
      patterns: [],
    };
    const file = validateProject(sparse);

    expect(file.name).toBe('Untitled');
    expect(file.timeSignature).toEqual({ numerator: 4, denominator: 4 });
    expect(file.masterVolumeDb).toBe(0);
    expect(file.loop).toBeNull();
  });

  it('diagnoses a wrong file type before anything else', () => {
    // Fifty "missing field" errors would obscure the actual problem.
    expect(() => validateProject({ ...minimalFile(), format: 'ableton' })).toThrow(
      /format: expected "modulab-project"/,
    );
  });

  it('rejects a non-object', () => {
    for (const value of [null, 42, 'text', []]) {
      expect(() => validateProject(value)).toThrow(ProjectValidationError);
    }
  });

  it('reports the exact path of a bad value', () => {
    const file = minimalFile();
    file.tracks = [
      {
        id: 'lead',
        instrumentId: 'polySynth',
        parameters: { cutoff: 'loud' },
      },
    ];

    expect(() => validateProject(file)).toThrow(
      /tracks\[0\]\.parameters\.cutoff: expected a finite number, received "loud"/,
    );
  });

  it('rejects non-finite numbers rather than clamping them', () => {
    // NaN in a file means the file is wrong; silently substituting 0 would hide that
    // and produce a project that does not sound like the one saved.
    expect(() => validateProject({ ...minimalFile(), tempo: Number.NaN })).toThrow(
      /tempo: expected a finite number/,
    );
  });

  it('enforces the tempo range', () => {
    expect(() => validateProject({ ...minimalFile(), tempo: 5 })).toThrow(/tempo: expected at least/);
    expect(() => validateProject({ ...minimalFile(), tempo: 5000 })).toThrow(
      /tempo: expected at most/,
    );
  });

  it('rejects an unsupported time signature denominator', () => {
    expect(() =>
      validateProject({ ...minimalFile(), timeSignature: { numerator: 4, denominator: 5 } }),
    ).toThrow(/timeSignature\.denominator: expected one of/);
  });

  it('rejects an empty or inverted loop', () => {
    expect(() => validateProject({ ...minimalFile(), loop: { start: 4, end: 4 } })).toThrow(
      /loop\.end: must exceed loop\.start/,
    );
    expect(() => validateProject({ ...minimalFile(), loop: { start: 8, end: 2 } })).toThrow(
      /loop\.end/,
    );
  });

  it('rejects a step count that disagrees with the grid', () => {
    // Otherwise the pattern would silently lose notes off its end.
    const file = minimalFile();
    file.patterns = [
      { id: 'p', trackId: 't', lengthBeats: 4, stepsPerBeat: 4, steps: [null, null] },
    ];

    expect(() => validateProject(file)).toThrow(/patterns\[0\]\.steps: expected 16 steps/);
  });

  it('rejects an out-of-range pitch or velocity', () => {
    const file = minimalFile();
    file.patterns = [
      {
        id: 'p',
        trackId: 't',
        lengthBeats: 0.25,
        stepsPerBeat: 4,
        steps: [{ pitch: 500, velocity: 1, length: 1 }],
      },
    ];
    expect(() => validateProject(file)).toThrow(/patterns\[0\]\.steps\[0\]\.pitch/);

    const velocities = minimalFile();
    velocities.patterns = [
      {
        id: 'p',
        trackId: 't',
        lengthBeats: 0.25,
        stepsPerBeat: 4,
        steps: [{ pitch: 60, velocity: 4, length: 1 }],
      },
    ];
    expect(() => validateProject(velocities)).toThrow(/patterns\[0\]\.steps\[0\]\.velocity/);
  });

  it('carries the path on the error object, so a UI can point at it', () => {
    try {
      validateProject({ ...minimalFile(), masterVolumeDb: 'loud' });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ProjectValidationError);
      expect((error as ProjectValidationError).path).toBe('masterVolumeDb');
    }
  });

  it('reports invalid JSON clearly', () => {
    expect(() => parseProject('{ not json')).toThrow(/not valid JSON/);
  });
});

describe('loading with missing modules', () => {
  function fileWithUnknownModules(): ProjectFile {
    const file = minimalFile();
    file.tracks = [
      { id: 'a', instrumentId: 'polySynth', effects: [{ effectId: 'flangerator' }] },
      { id: 'b', instrumentId: 'theremin' },
    ];
    file.patterns = [
      { id: 'p', trackId: 'b', lengthBeats: 1, stepsPerBeat: 4, steps: [null, null, null, null] },
    ];
    return validateProject(file);
  }

  it('refuses by default, naming what is missing and what exists', () => {
    // Silently opening a different-sounding version of someone's project is worse
    // than refusing to open it.
    const { context } = createTestContext();
    const studio = new Studio({ context, ticker: new ManualTicker() });

    expect(() => loadProject(studio, fileWithUnknownModules())).toThrow(
      /unknown effect "flangerator".*Registered:/s,
    );
  });

  it('recovers what it can in lenient mode, reporting every loss', () => {
    const { context } = createTestContext();
    const studio = new Studio({ context, ticker: new ManualTicker() });

    const report = loadProject(studio, fileWithUnknownModules(), { lenient: true });

    expect(report.trackCount).toBe(1);
    expect(studio.engine.getTrack('a')).toBeDefined();
    expect(studio.engine.getTrack('b')).toBeUndefined();
    expect(report.warnings).toHaveLength(3);
    expect(report.warnings.join('\n')).toMatch(/flangerator/);
    expect(report.warnings.join('\n')).toMatch(/theremin/);
  });

  it('keeps a pattern whose track was skipped, rather than discarding the notes', () => {
    // The notes are still the user's work. The engine reports the resulting notes as
    // dropped instead of crashing, so a missing module never becomes lost music.
    const { context } = createTestContext();
    const studio = new Studio({ context, ticker: new ManualTicker() });
    const loadReport = loadProject(studio, fileWithUnknownModules(), { lenient: true });

    const orphan = studio.getPattern('p');
    expect(orphan).toBeDefined();
    expect(orphan?.trackId).toBe('b');
    expect(studio.engine.getTrack('b')).toBeUndefined();
    expect(loadReport.warnings.join('\n')).toMatch(/Pattern "p" addresses track "b"/);
  });
});

describe('readProjectFile', () => {
  it('migrates then validates', () => {
    const v1 = {
      format: PROJECT_FORMAT,
      version: 1,
      name: 'Old',
      bpm: 90,
      tracks: [{ id: 'a', instrumentId: 'polySynth' }],
      patterns: [],
    };

    const file = readProjectFile(v1);
    expect(file.version).toBe(PROJECT_VERSION);
    expect(file.tempo).toBe(90);
    expect(file.tracks[0]?.effects).toEqual([]);
  });
});
