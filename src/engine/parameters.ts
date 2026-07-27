/**
 * Self-describing parameters.
 *
 * Every synth module and effect declares its controls as *data* — id, range,
 * default, unit, response curve — instead of exposing ad-hoc setters. Three
 * things then come for free, and each of them is a place where a hand-rolled
 * design would need code per module:
 *
 * - **UI.** One generic control component renders any module's parameters. Adding
 *   a module never means writing a new panel.
 * - **Persistence.** {@link ParameterSet.snapshot} and {@link ParameterSet.restore}
 *   serialise any module without knowing what it is, so the save format does not
 *   grow a special case per module type.
 * - **Validation.** Out-of-range values are clamped at one choke point, so a
 *   corrupt project file cannot push a filter cutoff to a value that makes the
 *   audio graph produce NaN — which, in Web Audio, silences the entire output
 *   until the context is rebuilt.
 *
 * The response curve matters musically. Frequency and time are perceived
 * logarithmically: a linear cutoff slider spends most of its travel in a range
 * that all sounds equally bright, while an exponential one feels even.
 */

import { clamp, EventBus, type Registrable } from '@/core';

/** How a normalised [0, 1] control position maps onto a parameter's range. */
export type ParameterCurve = 'linear' | 'exponential';

/** A parameter's declared shape. Immutable and shared between instances. */
export interface ParameterDescriptor extends Registrable {
  readonly id: string;
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  /** Display suffix, e.g. `Hz`, `dB`, `s`. Presentation only. */
  readonly unit?: string;
  /** Quantisation step for UI controls. Not enforced on programmatic writes. */
  readonly step?: number;
  /** Defaults to `linear`. `exponential` requires a strictly positive range. */
  readonly curve?: ParameterCurve;
  /**
   * Labels for an enumerated parameter, indexed by value.
   *
   * Keeps discrete choices (waveform, filter type) inside the same numeric system
   * as continuous ones, so persistence and automation need no special case, while
   * still giving the UI enough information to render a menu instead of a slider.
   */
  readonly choices?: readonly string[];
}

/** A plain id-to-value map, as stored in a project file. */
export type ParameterValues = Readonly<Record<string, number>>;

export interface ParameterSetEvents extends Record<string, unknown> {
  'parameter:change': { id: string; value: number; previous: number };
}

/**
 * Validates and freezes a parameter descriptor.
 *
 * Validation happens once, at module-definition time, so a typo in a range is a
 * load-time error rather than a mysterious silent parameter later.
 */
export function defineParameter(descriptor: ParameterDescriptor): ParameterDescriptor {
  const { id, min, max, defaultValue, curve, step } = descriptor;

  if (id.length === 0) {
    throw new TypeError('Parameter id must not be empty');
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    throw new RangeError(`Parameter "${id}" has a non-finite range`);
  }
  if (min >= max) {
    throw new RangeError(`Parameter "${id}" has min ${min} not below max ${max}`);
  }
  if (defaultValue < min || defaultValue > max) {
    throw new RangeError(
      `Parameter "${id}" default ${defaultValue} lies outside [${min}, ${max}]`,
    );
  }
  if (curve === 'exponential' && min <= 0) {
    throw new RangeError(
      `Parameter "${id}" is exponential, which requires min > 0 (received ${min})`,
    );
  }
  if (step !== undefined && step <= 0) {
    throw new RangeError(`Parameter "${id}" has non-positive step ${step}`);
  }

  const { choices } = descriptor;
  if (choices !== undefined) {
    if (choices.length < 2) {
      throw new RangeError(`Enumerated parameter "${id}" needs at least two choices`);
    }
    // The range must index the choice list exactly, otherwise a UI menu and the
    // clamped value would disagree about what is selectable.
    if (min !== 0 || max !== choices.length - 1) {
      throw new RangeError(
        `Enumerated parameter "${id}" must span [0, ${choices.length - 1}] to match its choices`,
      );
    }
    if (curve === 'exponential') {
      throw new RangeError(`Enumerated parameter "${id}" cannot use an exponential curve`);
    }
  }

  return Object.freeze({ ...descriptor });
}

/**
 * Live values for one module's parameters.
 *
 * Emits on change so the audio graph and the UI can both react without either
 * knowing about the other.
 */
export class ParameterSet {
  readonly events = new EventBus<ParameterSetEvents>();

  readonly descriptors: readonly ParameterDescriptor[];

  readonly #byId = new Map<string, ParameterDescriptor>();
  readonly #values = new Map<string, number>();

  constructor(descriptors: readonly ParameterDescriptor[], initial: ParameterValues = {}) {
    this.descriptors = Object.freeze([...descriptors]);

    for (const descriptor of descriptors) {
      if (this.#byId.has(descriptor.id)) {
        throw new Error(`Duplicate parameter id "${descriptor.id}"`);
      }
      this.#byId.set(descriptor.id, descriptor);
      this.#values.set(descriptor.id, descriptor.defaultValue);
    }

    // Unknown ids in `initial` are ignored rather than fatal: a project saved by
    // a newer build may mention parameters this one has not heard of, and losing
    // one control is better than refusing to open the file.
    for (const [id, value] of Object.entries(initial)) {
      if (this.#byId.has(id)) {
        this.set(id, value);
      }
    }
  }

  get ids(): string[] {
    return [...this.#byId.keys()];
  }

  has(id: string): boolean {
    return this.#byId.has(id);
  }

  /** The descriptor for `id`, throwing if it was never declared. */
  descriptor(id: string): ParameterDescriptor {
    const descriptor = this.#byId.get(id);
    if (!descriptor) {
      throw new Error(`Unknown parameter "${id}". Declared: ${this.ids.join(', ') || '(none)'}`);
    }
    return descriptor;
  }

  /** Current value of `id`. Throws for an undeclared parameter. */
  get(id: string): number {
    const value = this.#values.get(id);
    if (value === undefined) {
      throw new Error(`Unknown parameter "${id}". Declared: ${this.ids.join(', ') || '(none)'}`);
    }
    return value;
  }

  /**
   * Writes `value`, clamped to the declared range. Returns the applied value.
   *
   * Non-finite input is rejected outright: a NaN reaching an `AudioParam`
   * poisons the node and silences everything downstream, and it is far easier to
   * diagnose here than three modules later.
   */
  set(id: string, value: number): number {
    const descriptor = this.descriptor(id);
    if (!Number.isFinite(value)) {
      throw new RangeError(`Parameter "${id}" cannot be set to ${String(value)}`);
    }

    const applied = clamp(value, descriptor.min, descriptor.max);
    const previous = this.#values.get(id) ?? descriptor.defaultValue;
    if (applied === previous) {
      return applied;
    }

    this.#values.set(id, applied);
    this.events.emit('parameter:change', { id, value: applied, previous });
    return applied;
  }

  /** Position of `id` on its control, in [0, 1], honouring the curve. */
  getNormalized(id: string): number {
    const descriptor = this.descriptor(id);
    const value = this.get(id);

    if (descriptor.curve === 'exponential') {
      return Math.log(value / descriptor.min) / Math.log(descriptor.max / descriptor.min);
    }
    return (value - descriptor.min) / (descriptor.max - descriptor.min);
  }

  /** Writes `id` from a normalised control position in [0, 1]. */
  setNormalized(id: string, position: number): number {
    const descriptor = this.descriptor(id);
    const t = clamp(position, 0, 1);

    const value =
      descriptor.curve === 'exponential'
        ? descriptor.min * (descriptor.max / descriptor.min) ** t
        : descriptor.min + t * (descriptor.max - descriptor.min);

    return this.set(id, value);
  }

  /** All current values, suitable for serialisation. */
  snapshot(): Record<string, number> {
    return Object.fromEntries(this.#values);
  }

  /** Applies a snapshot. Unknown ids are ignored; see the constructor. */
  restore(values: ParameterValues): void {
    for (const [id, value] of Object.entries(values)) {
      if (this.#byId.has(id) && Number.isFinite(value)) {
        this.set(id, value);
      }
    }
  }

  /** Returns every parameter to its declared default. */
  reset(): void {
    for (const descriptor of this.descriptors) {
      this.set(descriptor.id, descriptor.defaultValue);
    }
  }
}
