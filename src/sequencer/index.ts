/**
 * Public surface of the `sequencer` layer.
 *
 * Decides *what* should be played and when, in musical time. Depends on `core` for
 * the note contracts and on `theory` for musical knowledge — and deliberately not
 * on `engine`: a pattern has no idea whether a synthesiser, a sampler or a text log
 * is listening.
 *
 * Both sources here implement {@link NoteSource}, so the scheduler treats a stored
 * grid and a generated arpeggio identically.
 */

export { Pattern, type PatternEvents, type PatternOptions, type Step } from './Pattern';
export {
  Arpeggiator,
  ARP_DIRECTIONS,
  type ArpDirection,
  type ArpeggiatorOptions,
} from './Arpeggiator';
