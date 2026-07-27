import { describe, expect, it } from 'vitest';

import { migrateToCurrent, MIGRATIONS, PROJECT_FORMAT, PROJECT_VERSION } from '@/io';
import { ProjectValidationError } from '@/io';

describe('migration chain', () => {
  it('has a migration for every version below the current one', () => {
    // A meta-test with real value: it fails the moment PROJECT_VERSION is bumped
    // without a corresponding migration, which is otherwise only discovered by a user
    // whose file will no longer open.
    for (let version = 1; version < PROJECT_VERSION; version += 1) {
      expect(MIGRATIONS[version], `missing migration from version ${version}`).toBeDefined();
    }
  });

  it('leaves an already-current file untouched', () => {
    const current = { format: PROJECT_FORMAT, version: PROJECT_VERSION, tempo: 100 };
    expect(migrateToCurrent(current)).toBe(current);
  });

  it('rejects a missing or nonsensical version', () => {
    for (const version of [undefined, null, 'two', 0, -1, 1.5]) {
      expect(() => migrateToCurrent({ format: PROJECT_FORMAT, version })).toThrow(
        ProjectValidationError,
      );
    }
  });

  it('refuses a file from a newer build, naming both versions', () => {
    // Guessing at a format that did not exist yet cannot be done safely, and a clear
    // refusal beats silently discarding whatever the newer build added.
    expect(() =>
      migrateToCurrent({ format: PROJECT_FORMAT, version: PROJECT_VERSION + 5 }),
    ).toThrow(/saved by a newer version of ModuLab/);
  });
});

describe('v1 to v2', () => {
  const v1 = () => ({
    format: PROJECT_FORMAT,
    version: 1,
    name: 'Legacy',
    bpm: 96,
    tracks: [
      { id: 'lead', instrumentId: 'polySynth', parameters: { cutoff: 700 } },
      { id: 'drums', instrumentId: 'drumKit' },
    ],
    patterns: [{ id: 'p', trackId: 'drums', lengthBeats: 1, stepsPerBeat: 4, steps: [] }],
  });

  it('advances the version', () => {
    expect(migrateToCurrent(v1()).version).toBe(2);
  });

  it('renames bpm to tempo', () => {
    expect(migrateToCurrent(v1()).tempo).toBe(96);
  });

  it('prefers an existing tempo when both fields are present', () => {
    const both = { ...v1(), tempo: 140 };
    expect(migrateToCurrent(both).tempo).toBe(140);
  });

  it('falls back to 120 when neither field is present', () => {
    const neither = { ...v1(), bpm: undefined };
    expect(migrateToCurrent(neither).tempo).toBe(120);
  });

  it('gives every track an empty effect chain', () => {
    // v1 had no way to express effects, so anything other than "none" would change how
    // an existing project sounds.
    const tracks = migrateToCurrent(v1()).tracks as { effects: unknown[] }[];
    expect(tracks.map((track) => track.effects)).toEqual([[], []]);
  });

  it('enables every pattern', () => {
    // Likewise: v1 patterns were always active.
    const patterns = migrateToCurrent(v1()).patterns as { enabled: boolean }[];
    expect(patterns.every((pattern) => pattern.enabled)).toBe(true);
  });

  it('preserves fields it does not touch', () => {
    const migrated = migrateToCurrent(v1());
    expect(migrated.name).toBe('Legacy');

    const tracks = migrated.tracks as { id: string; parameters?: Record<string, number> }[];
    expect(tracks[0]?.id).toBe('lead');
    expect(tracks[0]?.parameters?.cutoff).toBe(700);
  });

  it('does not overwrite fields a partially upgraded file already has', () => {
    // Defensive: hand-edited files exist, and a migration that clobbered existing data
    // would be worse than one that did nothing.
    const partial = {
      ...v1(),
      tracks: [{ id: 'lead', instrumentId: 'polySynth', effects: [{ effectId: 'delay' }] }],
      patterns: [
        {
          id: 'p',
          trackId: 'lead',
          lengthBeats: 1,
          stepsPerBeat: 4,
          steps: [],
          enabled: false,
        },
      ],
    };

    const migrated = migrateToCurrent(partial);
    expect((migrated.tracks as { effects: unknown[] }[])[0]?.effects).toHaveLength(1);
    expect((migrated.patterns as { enabled: boolean }[])[0]?.enabled).toBe(false);
  });

  it('tolerates missing collections', () => {
    const bare = { format: PROJECT_FORMAT, version: 1, bpm: 100 };
    const migrated = migrateToCurrent(bare);

    expect(migrated.tracks).toEqual([]);
    expect(migrated.patterns).toEqual([]);
  });
});
