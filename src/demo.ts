/**
 * The project the application opens with.
 *
 * A demo has a job beyond being pleasant: it should exercise the parts of the system
 * that are easy to get wrong, so that opening the page is itself a smoke test. This one
 * uses all three instruments, an effect chain two deep, three monophonic drum patterns
 * on a single track, a bass line generated from a scale, and a generative arpeggiator
 * alongside stored patterns.
 *
 * The melodic content is derived from `theory` rather than typed in as note numbers.
 * That is partly to demonstrate the layer, and partly because scale degrees are how a
 * musician would describe this: transposing the whole thing is a one-line change to the
 * key, not sixteen edits.
 */

import { beats, midiNote, type MidiNote } from '@/core';
import { Arpeggiator, type Pattern } from '@/sequencer';
import type { Studio } from '@/Studio';
import { diatonicChord, Scale } from '@/theory';

/** General MIDI percussion pitches for the drums used here. */
const KICK = midiNote(36);
const SNARE = midiNote(38);
const HAT = midiNote(42);

/** Fills the given steps of `pattern` with one pitch. */
function place(
  pattern: Pattern,
  pitch: MidiNote,
  steps: readonly number[],
  velocity = 0.9,
  length = 1,
): void {
  for (const step of steps) {
    pattern.setStep(step, { pitch, velocity, length });
  }
}

/**
 * Builds the demo project into `studio`, replacing whatever it contained.
 *
 * The key is A minor; changing `key` below transposes the bass and the arpeggio
 * together, because both are derived from the same scale.
 */
export function buildDemoProject(studio: Studio): void {
  studio.clear();
  studio.name = 'ModuLab Demo';
  studio.transport.setBpm(112);
  studio.transport.setLoop({ start: beats(0), end: beats(8) });

  const key = Scale.from('A', 'aeolian');

  buildDrums(studio);
  buildBass(studio, key);
  buildLead(studio, key);
}

/**
 * A drum track carrying three separate monophonic patterns.
 *
 * One `Pattern` step holds one note, so a kit part is several patterns rather than a
 * polyphonic grid. That falls out of the model, and it doubles as a demonstration that a
 * track accepts any number of note sources.
 */
function buildDrums(studio: Studio): void {
  studio.createTrack({
    id: 'drums',
    instrumentId: 'drumKit',
    name: 'Drums',
    volumeDb: -4,
    values: { decay: 1.1, snap: 0.7, tone: 7200 },
  });

  const grid = { trackId: 'drums', lengthBeats: 4, stepsPerBeat: 4 } as const;

  place(studio.createPattern({ ...grid, id: 'kick', name: 'Kick' }), KICK, [0, 6, 8, 14], 1);
  place(studio.createPattern({ ...grid, id: 'snare', name: 'Snare' }), SNARE, [4, 12], 0.85);
  place(
    studio.createPattern({ ...grid, id: 'hat', name: 'Hats' }),
    HAT,
    [2, 3, 6, 10, 11, 14],
    0.55,
  );
}

/**
 * A bass line written as scale degrees.
 *
 * Degrees rather than pitches: `0` is the root wherever the key happens to be, so the
 * line stays musically correct under transposition.
 */
function buildBass(studio: Studio, key: Scale): void {
  studio.createTrack({
    id: 'bass',
    instrumentId: 'polySynth',
    name: 'Bass',
    volumeDb: -5,
    values: {
      waveA: 2,
      waveB: 0,
      oscMix: 0.3,
      detune: 4,
      cutoff: 420,
      resonance: 6,
      filterEnv: 0.55,
      attack: 0.004,
      decay: 0.18,
      sustain: 0.35,
      release: 0.12,
    },
  });
  studio.engine.addEffect('bass', 'distortion', {
    id: 'bass-drive',
    values: { drive: 0.25, tone: 3000, trim: -8, mix: 0.6 },
  });

  const pattern = studio.createPattern({
    id: 'bassline',
    trackId: 'bass',
    name: 'Bass',
    lengthBeats: 8,
    stepsPerBeat: 2,
  });

  // Step index paired with a scale degree. Degree 0 is A, 4 is the fifth, −3 the
  // sixth below, and so on; the octave is chosen once, below.
  const line: readonly (readonly [step: number, degree: number])[] = [
    [0, 0],
    [3, 0],
    [4, 2],
    [6, 4],
    [8, 3],
    [11, 3],
    [12, 5],
    [14, 4],
  ];

  for (const [step, degree] of line) {
    pattern.setStep(step, {
      pitch: key.degreeToNote(degree, 2),
      velocity: 0.9,
      length: 1,
    });
  }
}

/**
 * An FM lead driven by a generative source rather than a stored pattern.
 *
 * The arpeggiator holds the chord on the scale's sixth degree, which in A minor is an F
 * major triad — the chord is derived, not chosen, so it stays diatonic if the key
 * changes.
 */
function buildLead(studio: Studio, key: Scale): void {
  studio.createTrack({
    id: 'lead',
    instrumentId: 'fmSynth',
    name: 'Lead',
    volumeDb: -12,
    pan: 0.2,
    values: { ratio: 2, index: 260, modDecay: 0.22, modSustain: 0.08, decay: 0.35, sustain: 0.15 },
  });

  studio.engine.addEffect('lead', 'delay', {
    id: 'lead-delay',
    // Dotted eighth at 112 BPM, the classic self-syncing delay time.
    values: { time: 0.803, feedback: 0.42, damping: 2600, mix: 0.32 },
  });
  studio.engine.addEffect('lead', 'reverb', {
    id: 'lead-reverb',
    values: { size: 2.6, decay: 2.4, preDelay: 0.03, damping: 6000, mix: 0.3 },
  });

  studio.addSource(
    new Arpeggiator({
      id: 'lead-arp',
      trackId: 'lead',
      notes: diatonicChord(key, 5, { octave: 4 }),
      direction: 'upDown',
      rate: 3,
      octaves: 2,
      gate: 0.45,
      velocity: 0.6,
    }),
  );
}
