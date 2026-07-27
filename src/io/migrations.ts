/**
 * Forward migrations for the project format.
 *
 * The rule this file exists to enforce: **the reader only ever understands the current
 * version.** Anything older is transformed into the current shape first, by a chain of
 * small single-step migrations. The alternative — teaching the reader to cope with
 * every historical variant — means every field access grows a conditional, and by the
 * fourth version nobody can tell which combinations are actually possible.
 *
 * Consequences worth being explicit about:
 *
 * - Each migration handles exactly one version bump and is never revised afterwards.
 *   Editing an old migration changes how already-saved files load, which is how a
 *   format quietly corrupts its own history.
 * - Migrations operate on raw `Record<string, unknown>`, not on typed objects. A v1
 *   file does not satisfy the v2 types, so typing the input would be a lie — and the
 *   v1 types would have to be kept alive forever to express it.
 * - Migrations are permissive. They fill in defaults and rename fields; they do not
 *   validate. Validation happens once, afterwards, against the current schema, so
 *   there is exactly one place where a malformed file is rejected.
 * - A file from a *newer* version is refused outright. Guessing at a format that did
 *   not exist yet cannot be done safely, and a clear refusal is better than silently
 *   discarding whatever the newer build added.
 */

import { PROJECT_VERSION } from './schema';
import { asRecord, invalid } from './validate';

/** Transforms a project one version forward. */
export type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;

/**
 * v1 → v2.
 *
 * Version 1 predates per-track effect chains, named the tempo field `bpm`, and had no
 * per-pattern enable flag. The defaults chosen here reproduce v1 behaviour: no
 * effects, and every pattern active — a v1 project had no way to express either
 * concept, so anything else would change how an existing project sounds.
 */
const migrateV1ToV2: Migration = (raw) => {
  const tracks = Array.isArray(raw.tracks) ? raw.tracks : [];
  const patterns = Array.isArray(raw.patterns) ? raw.patterns : [];

  return {
    ...raw,
    version: 2,
    // `bpm` was renamed to `tempo`; keep whichever is present.
    tempo: raw.tempo ?? raw.bpm ?? 120,
    tracks: tracks.map((track) => {
      const record = typeof track === 'object' && track !== null ? track : {};
      return { effects: [], ...record };
    }),
    patterns: patterns.map((pattern) => {
      const record = typeof pattern === 'object' && pattern !== null ? pattern : {};
      return { enabled: true, ...record };
    }),
  };
};

/**
 * The migration for each version, keyed by the version it upgrades *from*.
 *
 * A gap in this table for a version below {@link PROJECT_VERSION} is a bug, and
 * {@link migrateToCurrent} reports it as one rather than proceeding.
 */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {
  1: migrateV1ToV2,
};

/**
 * Brings a raw project up to {@link PROJECT_VERSION}.
 *
 * Returns the input unchanged when it is already current. The step counter guards
 * against a migration that fails to advance the version, which would otherwise loop
 * forever on the main thread.
 */
export function migrateToCurrent(raw: Record<string, unknown>, path = ''): Record<string, unknown> {
  const declared = raw.version;
  if (typeof declared !== 'number' || !Number.isInteger(declared) || declared < 1) {
    return invalid(path === '' ? 'version' : `${path}.version`, `expected a version of 1 or more`);
  }

  if (declared > PROJECT_VERSION) {
    return invalid(
      path === '' ? 'version' : `${path}.version`,
      `this project was saved by a newer version of ModuLab (format ${declared}, ` +
        `this build reads up to ${PROJECT_VERSION})`,
    );
  }

  let current = raw;
  let version = declared;

  for (let step = 0; version < PROJECT_VERSION; step += 1) {
    if (step > PROJECT_VERSION) {
      return invalid(path, `migration from version ${version} did not advance the format`);
    }

    const migration = MIGRATIONS[version];
    if (!migration) {
      return invalid(path, `no migration available from format version ${version}`);
    }

    current = asRecord(migration(current), path);
    const next = current.version;
    if (typeof next !== 'number' || next <= version) {
      return invalid(path, `migration from version ${version} did not advance the format`);
    }
    version = next;
  }

  return current;
}
