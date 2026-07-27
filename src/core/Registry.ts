/**
 * A generic, id-keyed catalogue of pluggable things.
 *
 * This is the project's main extensibility mechanism. Scales, chord qualities,
 * synth modules and effects are all *registered* rather than hardcoded, so
 * adding a new one never means editing a `switch` statement in the middle of the
 * engine — the classic place where "extensible" designs quietly stop being
 * extensible. A consumer adds an entry from outside and everything that iterates
 * the registry (menus, save-file validation, the audio graph builder) picks it up
 * for free.
 *
 * Two decisions worth noting:
 *
 * - Registering a duplicate id **throws** unless `replace` is passed. Silent
 *   overwrites are how two plugins end up fighting over one name and the loser
 *   never finds out.
 * - {@link require} reports the ids it does know about. When a save file
 *   references a module that was never registered, the error should say what was
 *   available, not just what was missing.
 */

/** Minimum contract for a registry entry: a stable, unique id. */
export interface Registrable {
  readonly id: string;
}

export interface RegisterOptions {
  /** Permit replacing an existing entry with the same id. */
  readonly replace?: boolean;
}

export class Registry<TEntry extends Registrable> {
  readonly #entries = new Map<string, TEntry>();

  /** Human-readable name of what is being catalogued, used in error messages. */
  readonly #label: string;

  constructor(label: string, entries: readonly TEntry[] = []) {
    this.#label = label;
    this.registerAll(entries);
  }

  get size(): number {
    return this.#entries.size;
  }

  /** Adds an entry. Throws on a duplicate id unless `replace` is set. */
  register(entry: TEntry, options: RegisterOptions = {}): this {
    if (entry.id.length === 0) {
      throw new TypeError(`${this.#label} entries must have a non-empty id`);
    }
    if (this.#entries.has(entry.id) && options.replace !== true) {
      throw new Error(
        `${this.#label} "${entry.id}" is already registered. ` +
          `Pass { replace: true } if overriding it is intended.`,
      );
    }
    this.#entries.set(entry.id, entry);
    return this;
  }

  /** Adds several entries, in order. */
  registerAll(entries: readonly TEntry[], options: RegisterOptions = {}): this {
    for (const entry of entries) {
      this.register(entry, options);
    }
    return this;
  }

  /** Looks up an entry, or `undefined` when absent. */
  get(id: string): TEntry | undefined {
    return this.#entries.get(id);
  }

  /** Looks up an entry, throwing a diagnostic listing known ids when absent. */
  require(id: string): TEntry {
    const entry = this.#entries.get(id);
    if (!entry) {
      throw new Error(
        `Unknown ${this.#label} "${id}". Registered: ${this.ids().join(', ') || '(none)'}`,
      );
    }
    return entry;
  }

  has(id: string): boolean {
    return this.#entries.has(id);
  }

  /** Registered ids, in registration order. */
  ids(): string[] {
    return [...this.#entries.keys()];
  }

  /** Registered entries, in registration order. */
  all(): readonly TEntry[] {
    return [...this.#entries.values()];
  }

  /** Removes an entry. Returns whether anything was removed. */
  unregister(id: string): boolean {
    return this.#entries.delete(id);
  }

  clear(): void {
    this.#entries.clear();
  }
}
