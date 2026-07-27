/**
 * A minimal, fully typed publish/subscribe bus.
 *
 * The bus is the decoupling seam of the whole application: the sequencer
 * announces that a note should sound, the engine hears it and produces audio,
 * the UI hears it and lights up a step. None of those three modules holds a
 * reference to the others, so any of them can be replaced or tested in
 * isolation — which is precisely the extensibility the architecture is after.
 *
 * Design notes:
 * - Event names and payload shapes are declared once as a map type, so
 *   `emit('note:on', …)` is checked against the payload the listener expects.
 * - `on()` returns an unsubscribe function rather than requiring the caller to
 *   hold onto the original listener reference for a later `off()`. Forgetting to
 *   detach listeners is the usual cause of leaks in long-lived audio apps.
 * - A throwing listener is contained and reported, never allowed to abort the
 *   dispatch loop. In an audio callback one buggy view must not silence the
 *   engine.
 */

/** Constraint for the event-map types passed to {@link EventBus}. */
export type EventMap = Record<string, unknown>;

/** Handler invoked with the payload of the event it is registered for. */
export type Listener<TPayload> = (payload: TPayload) => void;

/** Detaches a previously registered listener. Idempotent. */
export type Unsubscribe = () => void;

/** Notified when a listener throws, so failures surface instead of vanishing. */
export type ErrorReporter = (error: unknown, event: string) => void;

const defaultErrorReporter: ErrorReporter = (error, event) => {
  console.error(`[EventBus] listener for "${event}" threw:`, error);
};

export class EventBus<TEvents extends EventMap> {
  /**
   * Listener storage. The value type is deliberately loose: each Set only ever
   * holds listeners for its own key, but TypeScript cannot express that
   * correlation across a heterogeneous Map, so the invariant is enforced by the
   * narrow public signatures of `on`/`emit` and the casts are confined here.
   */
  readonly #listeners = new Map<keyof TEvents, Set<Listener<never>>>();

  readonly #reportError: ErrorReporter;

  constructor(reportError: ErrorReporter = defaultErrorReporter) {
    this.#reportError = reportError;
  }

  /**
   * Registers `listener` for `event`.
   *
   * Registering the same function twice is a no-op — the underlying Set
   * deduplicates — so the returned unsubscribe still removes it cleanly.
   */
  on<TKey extends keyof TEvents & string>(
    event: TKey,
    listener: Listener<TEvents[TKey]>,
  ): Unsubscribe {
    let listeners = this.#listeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.#listeners.set(event, listeners);
    }
    listeners.add(listener as Listener<never>);

    return () => {
      this.off(event, listener);
    };
  }

  /** Registers `listener` for the next occurrence of `event` only. */
  once<TKey extends keyof TEvents & string>(
    event: TKey,
    listener: Listener<TEvents[TKey]>,
  ): Unsubscribe {
    const unsubscribe = this.on(event, (payload) => {
      unsubscribe();
      listener(payload);
    });
    return unsubscribe;
  }

  /** Removes a specific listener. Safe to call for listeners already removed. */
  off<TKey extends keyof TEvents & string>(
    event: TKey,
    listener: Listener<TEvents[TKey]>,
  ): void {
    const listeners = this.#listeners.get(event);
    if (!listeners) {
      return;
    }
    listeners.delete(listener as Listener<never>);
    if (listeners.size === 0) {
      this.#listeners.delete(event);
    }
  }

  /**
   * Dispatches `payload` to every listener registered for `event`.
   *
   * The listener set is copied before iteration so a handler may subscribe or
   * unsubscribe during dispatch without disturbing the current pass — `once`
   * relies on exactly this.
   */
  emit<TKey extends keyof TEvents & string>(event: TKey, payload: TEvents[TKey]): void {
    const listeners = this.#listeners.get(event);
    if (!listeners || listeners.size === 0) {
      return;
    }

    for (const listener of [...listeners]) {
      try {
        (listener as Listener<TEvents[TKey]>)(payload);
      } catch (error) {
        this.#reportError(error, event);
      }
    }
  }

  /** Number of listeners for `event`, or for all events when omitted. */
  listenerCount(event?: keyof TEvents & string): number {
    if (event !== undefined) {
      return this.#listeners.get(event)?.size ?? 0;
    }
    let total = 0;
    for (const listeners of this.#listeners.values()) {
      total += listeners.size;
    }
    return total;
  }

  /** Detaches every listener, for `event` only or globally. Used on teardown. */
  clear(event?: keyof TEvents & string): void {
    if (event !== undefined) {
      this.#listeners.delete(event);
      return;
    }
    this.#listeners.clear();
  }
}
