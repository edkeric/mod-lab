/**
 * Public surface of the `core` layer.
 *
 * `core` is the foundation every other layer builds on, and it depends on
 * nothing — no Web Audio, no DOM, no third-party package. That constraint is
 * what lets the timing model be unit-tested deterministically and reused outside
 * the browser.
 *
 * Consumers should import from `@/core` rather than reaching into individual
 * files, so internal reorganisation stays invisible.
 */

export * from './units';
export * from './random';
export * from './clock';
export * from './events';
export { EventBus, type EventMap, type ErrorReporter, type Listener, type Unsubscribe } from './EventBus';
export { Registry, type Registrable, type RegisterOptions } from './Registry';
export {
  Transport,
  type BarBeatTick,
  type LoopRegion,
  type TimeSignature,
  type TransportEvents,
  type TransportOptions,
  type TransportState,
} from './Transport';
export { Scheduler, type SchedulerEvents, type SchedulerOptions } from './Scheduler';
