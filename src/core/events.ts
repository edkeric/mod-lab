/**
 * The contracts that connect *what should sound* to *what makes sound*.
 *
 * The sequencer never touches an `AudioNode`, and the engine never knows what a
 * pattern is. They meet only at the types in this file, which is what allows
 * either side to be swapped: a generative composer, a MIDI file reader or a live
 * keyboard can all act as a {@link NoteSource}, and any synth can consume the
 * resulting {@link ScheduledNote}s.
 */

import type { Beats, MidiNote, Seconds } from './units';

/**
 * A note to be played, positioned in musical time.
 *
 * Deliberately tempo-agnostic: a note knows *when* it happens in beats and *how
 * long* it lasts in beats, so changing the tempo reinterprets the whole
 * arrangement without rewriting a single event.
 */
export interface NoteEvent {
  /** Identifies the instrument that should play the note. */
  readonly trackId: string;
  readonly pitch: MidiNote;
  /** Normalised loudness in [0, 1]. Maps to envelope peak, not raw gain. */
  readonly velocity: number;
  /** Musical position at which the note starts. */
  readonly beat: Beats;
  /** Musical length of the note. */
  readonly duration: Beats;
}

/**
 * A {@link NoteEvent} resolved onto the audio hardware's timeline.
 *
 * `time` and `endTime` are absolute instants in the future — the engine passes
 * them straight to Web Audio's `start(when)` / `stop(when)`, which is what makes
 * timing sample-accurate rather than dependent on when JavaScript happened to
 * run.
 */
export interface ScheduledNote extends NoteEvent {
  readonly time: Seconds;
  readonly endTime: Seconds;
}

/**
 * The half-open musical interval `[startBeat, endBeat)` a source is being asked
 * about, together with the mapping onto absolute time.
 *
 * Half-open is essential: consecutive windows tile the timeline exactly, so no
 * note is ever emitted twice or dropped at a window boundary.
 */
export interface ScheduleWindow {
  /** Inclusive lower bound, in musical time. */
  readonly startBeat: Beats;
  /** Exclusive upper bound, in musical time. */
  readonly endBeat: Beats;
  /** Absolute audio time corresponding to {@link startBeat}. */
  readonly startTime: Seconds;
  /** Resolves any beat within the window to an absolute instant. */
  beatToTime(beat: Beats): Seconds;
}

/**
 * Anything that can be asked "which notes fall in this window?".
 *
 * Implementations must be **pure with respect to the window**: asking twice for
 * the same window must yield the same notes, because a source may legitimately
 * be queried again after a seek.
 */
export interface NoteSource {
  /** Stable identifier, used for diagnostics and for muting a source. */
  readonly id: string;
  /** Whether the scheduler should currently query this source. */
  readonly enabled: boolean;
  /** Notes starting within the window. Order is irrelevant. */
  notesInWindow(window: ScheduleWindow): readonly NoteEvent[];
}
