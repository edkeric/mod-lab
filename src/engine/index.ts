/**
 * Public surface of the `engine` layer.
 *
 * The only layer that touches Web Audio. It depends on `core` for timing and on
 * `theory` for nothing at all — an instrument is handed MIDI note numbers and does
 * not care which scale they came from.
 *
 * The `AudioContext` is injected rather than created here, so the same engine
 * drives real-time playback, offline rendering and a stub in tests.
 */

export * from './parameters';
export * from './types';
export * from './audio-utils';
export { AbstractEffect, AbstractInstrument } from './AbstractModule';
export { AudioContextClock } from './AudioClock';
export { EffectChain } from './EffectChain';
export { VoicePool, type Voice, type VoiceAllocation, type VoicePoolEvents, type VoicePoolOptions } from './VoicePool';
export { Track, MAX_TRACK_DB, SILENCE_DB, type TrackOptions } from './Track';
export {
  AudioEngine,
  MAX_MASTER_DB,
  MIN_MASTER_DB,
  type AudioEngineEvents,
  type AudioEngineOptions,
  type CreateTrackOptions,
} from './AudioEngine';
