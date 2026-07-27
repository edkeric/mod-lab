/**
 * Public surface of the `theory` layer.
 *
 * Musical knowledge, expressed as pure functions and immutable data. Nothing here
 * touches audio, timing or the DOM — a scale does not know what a sound is — so
 * this layer is the cheapest in the project to test and the safest to extend.
 *
 * Depends only on `core` (for branded units and the registry).
 */

export * from './pitch';
export * from './scales';
export * from './chords';
