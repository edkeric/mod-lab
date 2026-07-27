/**
 * An ordered, reorderable series of effects.
 *
 * Order is musically significant — distortion into reverb is a guitar amp in a
 * room, reverb into distortion is a room being destroyed — so the chain has to
 * support insertion and reordering, not just appending.
 *
 * The chain presents stable {@link input} and {@link output} nodes that never
 * change identity. Whatever is connected upstream and downstream stays connected
 * while effects are added, removed and reordered underneath. Without that
 * indirection, every mutation would force the owning track to rewire itself, and
 * a missed reconnection means silence.
 */

import type { Effect } from './types';

export class EffectChain {
  /** Stable entry point. Upstream connects here once and never again. */
  readonly input: GainNode;

  /** Stable exit point. Downstream connects from here once and never again. */
  readonly output: GainNode;

  #effects: Effect[] = [];
  #disposed = false;

  constructor(context: BaseAudioContext) {
    this.input = context.createGain();
    this.output = context.createGain();
    this.#rewire();
  }

  /** The effects, in signal order. */
  get effects(): readonly Effect[] {
    return [...this.#effects];
  }

  get size(): number {
    return this.#effects.length;
  }

  /**
   * Inserts `effect` at `index`, or at the end when omitted.
   *
   * An out-of-range index is clamped rather than rejected: the common caller is a
   * drag-and-drop gesture, where clamping is the expected behaviour.
   */
  add(effect: Effect, index?: number): this {
    this.#assertLive();
    if (this.#effects.some((existing) => existing.id === effect.id)) {
      throw new Error(`Effect "${effect.id}" is already in this chain`);
    }

    const position = index === undefined ? this.#effects.length : this.#clampIndex(index);
    this.#effects.splice(position, 0, effect);
    this.#rewire();
    return this;
  }

  /** Removes the effect with `id`, disposing it. Returns whether it was found. */
  remove(id: string): boolean {
    this.#assertLive();
    const index = this.#effects.findIndex((effect) => effect.id === id);
    if (index === -1) {
      return false;
    }

    const [removed] = this.#effects.splice(index, 1);
    this.#rewire();
    removed?.dispose();
    return true;
  }

  /** Moves the effect at `from` to `to`, clamping both. */
  move(from: number, to: number): this {
    this.#assertLive();
    const source = this.#clampIndex(from, this.#effects.length - 1);
    const target = this.#clampIndex(to, this.#effects.length - 1);
    if (source === target) {
      return this;
    }

    const [moved] = this.#effects.splice(source, 1);
    if (moved) {
      this.#effects.splice(target, 0, moved);
      this.#rewire();
    }
    return this;
  }

  find(id: string): Effect | undefined {
    return this.#effects.find((effect) => effect.id === id);
  }

  /** Removes and disposes every effect. */
  clear(): void {
    const removed = this.#effects;
    this.#effects = [];
    this.#rewire();
    for (const effect of removed) {
      effect.dispose();
    }
  }

  /** Disposes the chain and every effect in it. Safe to call twice. */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.clear();
    this.input.disconnect();
    this.output.disconnect();
    this.#disposed = true;
  }

  /**
   * Rebuilds the internal connections to match {@link effects}.
   *
   * Every mutation tears down and rebuilds the interior. That is cheap — Web Audio
   * connections are graph edges, not buffers — and it removes a whole class of bug
   * where an incremental rewire leaves a stale edge and the signal takes two paths
   * at once, doubling in level.
   */
  #rewire(): void {
    this.input.disconnect();
    for (const effect of this.#effects) {
      effect.output.disconnect();
    }

    if (this.#effects.length === 0) {
      this.input.connect(this.output);
      return;
    }

    let previous: AudioNode = this.input;
    for (const effect of this.#effects) {
      previous.connect(effect.input);
      previous = effect.output;
    }
    previous.connect(this.output);
  }

  #clampIndex(index: number, max = this.#effects.length): number {
    if (!Number.isFinite(index)) {
      return max;
    }
    return Math.min(Math.max(Math.trunc(index), 0), Math.max(max, 0));
  }

  #assertLive(): void {
    if (this.#disposed) {
      throw new Error('This EffectChain has been disposed');
    }
  }
}
