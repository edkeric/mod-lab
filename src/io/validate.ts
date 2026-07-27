/**
 * Small validation combinators for reading untrusted JSON.
 *
 * A project file is untrusted input: hand-edited, truncated by a failed download, or
 * written by a different build. Reading it with `as ProjectFile` would make the type
 * system lie and turn a malformed file into a `TypeError` several layers away from the
 * cause — or worse, into a NaN that reaches an `AudioParam` and silences the graph.
 *
 * These helpers thread a **path** through the read, so a failure says
 * `tracks[1].effects[0].parameters.feedback: expected a finite number, received "loud"`
 * rather than `Cannot read properties of undefined`. That difference is most of what
 * makes a file format debuggable by whoever hits the problem.
 *
 * **Trade-off, stated openly:** these throw on the first problem rather than
 * collecting every issue. A form would want the full list; a file loader mainly needs
 * to refuse clearly and say exactly where. The one-error approach is a fraction of the
 * code, and `ProjectValidationError` carries the path so a UI can still point at it. A
 * dedicated schema library would give both, at the cost of a dependency this project
 * does not otherwise need.
 */

/** Thrown when a project file does not match the expected shape. */
export class ProjectValidationError extends Error {
  /** Dotted path to the offending value, e.g. `tracks[0].volumeDb`. */
  readonly path: string;

  constructor(path: string, message: string) {
    super(path.length > 0 ? `${path}: ${message}` : message);
    this.name = 'ProjectValidationError';
    this.path = path;
  }
}

/** Fails the read at `path`. */
export function invalid(path: string, message: string): never {
  throw new ProjectValidationError(path, message);
}

/** Extends a path with an object key. */
export function child(path: string, key: string): string {
  return path.length > 0 ? `${path}.${key}` : key;
}

/** Extends a path with an array index. */
export function index(path: string, position: number): string {
  return `${path}[${position}]`;
}

/** Describes a value's type for an error message, without dumping large objects. */
function describe(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return `an array of ${value.length}`;
  }
  if (typeof value === 'string') {
    return JSON.stringify(value.length > 32 ? `${value.slice(0, 32)}…` : value);
  }
  if (typeof value === 'object') {
    return 'an object';
  }
  return String(value);
}

export function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return invalid(path, `expected an object, received ${describe(value)}`);
  }
  return value as Record<string, unknown>;
}

export function asArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) {
    return invalid(path, `expected an array, received ${describe(value)}`);
  }
  return value;
}

export function asString(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    return invalid(path, `expected a string, received ${describe(value)}`);
  }
  return value;
}

export interface NumberOptions {
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
}

/**
 * Reads a finite number, optionally bounded.
 *
 * Non-finite values are rejected rather than clamped: `NaN` in a project file means
 * the file is wrong, and quietly turning it into 0 would hide that while producing a
 * project that does not sound like the one that was saved.
 */
export function asNumber(value: unknown, path: string, options: NumberOptions = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return invalid(path, `expected a finite number, received ${describe(value)}`);
  }
  if (options.integer === true && !Number.isInteger(value)) {
    return invalid(path, `expected an integer, received ${value}`);
  }
  if (options.min !== undefined && value < options.min) {
    return invalid(path, `expected at least ${options.min}, received ${value}`);
  }
  if (options.max !== undefined && value > options.max) {
    return invalid(path, `expected at most ${options.max}, received ${value}`);
  }
  return value;
}

export function asBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    return invalid(path, `expected a boolean, received ${describe(value)}`);
  }
  return value;
}

/**
 * Reads a value that may be absent, substituting `fallback`.
 *
 * `null` counts as absent. Optional fields are how the format tolerates being read by
 * a build that predates a field being added.
 */
export function withDefault<TValue>(
  value: unknown,
  fallback: TValue,
  read: (value: unknown) => TValue,
): TValue {
  if (value === undefined || value === null) {
    return fallback;
  }
  return read(value);
}

/**
 * Reads a flat map of numbers, as used for module parameters.
 *
 * Unknown keys are preserved here and filtered later by the receiving
 * `ParameterSet`, which knows which ids it actually declares. Discarding them at this
 * layer would need the loader to know every module's parameter list — exactly the
 * coupling the self-describing parameter system exists to avoid.
 */
export function asNumberMap(value: unknown, path: string): Record<string, number> {
  const record = asRecord(value, path);
  const result: Record<string, number> = {};

  for (const [key, entry] of Object.entries(record)) {
    result[key] = asNumber(entry, child(path, key));
  }
  return result;
}
