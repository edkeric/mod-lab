/**
 * Helpers for exercising {@link NoteSource} implementations directly.
 *
 * A source's whole contract is expressed in terms of {@link ScheduleWindow}, so
 * testing one needs no transport, scheduler or audio context — just windows. These
 * helpers also let a test reproduce the scheduler's key behaviour, tiling the
 * timeline with consecutive half-open windows, which is where double-triggering and
 * dropped notes at boundaries would show up.
 */

import { beats, seconds, type NoteEvent, type NoteSource, type ScheduleWindow } from '@/core';

/** Builds a window covering `[startBeat, endBeat)` at a given tempo. */
export function makeWindow(
  startBeat: number,
  endBeat: number,
  tempo = 120,
  startTime = 0,
): ScheduleWindow {
  const secondsPerBeat = 60 / tempo;
  return {
    startBeat: beats(startBeat),
    endBeat: beats(endBeat),
    startTime: seconds(startTime),
    beatToTime: (beat) => seconds(startTime + (beat - startBeat) * secondsPerBeat),
  };
}

/**
 * Queries `source` over consecutive windows tiling `[from, to)`, as the scheduler
 * does, and returns everything collected.
 *
 * Any note appearing twice, or not at all, is a boundary bug.
 */
export function collectOverTiling(
  source: NoteSource,
  from: number,
  to: number,
  windowSize = 0.1,
): NoteEvent[] {
  const collected: NoteEvent[] = [];

  for (let start = from; start < to; start += windowSize) {
    const end = Math.min(start + windowSize, to);
    collected.push(...source.notesInWindow(makeWindow(start, end)));
  }
  return collected;
}
