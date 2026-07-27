import { beforeEach, describe, expect, it } from 'vitest';

import { beats, midiNote, seconds, type ScheduledNote } from '@/core';
import { dbToGain, instrumentRegistry, type Instrument, type ModuleContext } from '@/engine';
import { BUILT_IN_INSTRUMENTS, drumForPitch, registerBuiltInInstruments } from '@/modules';

import {
  createTestContext,
  FakeAudioParam,
  type FakeAudioContext,
  type FakeGainNode,
  type FakeOscillatorNode,
  type FakeSourceNode,
} from '../support/FakeAudioContext';

registerBuiltInInstruments();

/** A note on beat 0 lasting one beat, scheduled to start at `time`. */
function note(pitch: number, time = 1, endTime = 2, velocity = 0.8): ScheduledNote {
  return {
    trackId: 'test',
    pitch: midiNote(pitch),
    velocity,
    beat: beats(0),
    duration: beats(1),
    time: seconds(time),
    endTime: seconds(endTime),
  };
}

describe('built-in instruments', () => {
  let fake: FakeAudioContext;
  let moduleContext: ModuleContext;

  beforeEach(() => {
    const created = createTestContext();
    fake = created.fake;
    moduleContext = {
      context: created.context,
      now: () => seconds(created.fake.currentTime),
    };
  });

  const create = (definitionId: string): Instrument =>
    instrumentRegistry.require(definitionId).create(moduleContext, { id: `${definitionId}-1` });

  /** Source nodes the instrument created, in creation order. */
  const sources = (): FakeSourceNode[] =>
    [...fake.nodesOfKind('oscillator'), ...fake.nodesOfKind('bufferSource')] as FakeSourceNode[];

  describe('registry', () => {
    it('registers every built-in under a stable id', () => {
      for (const definition of BUILT_IN_INSTRUMENTS) {
        expect(instrumentRegistry.get(definition.id)).toBe(definition);
      }
    });

    it('re-registration is idempotent', () => {
      expect(() => registerBuiltInInstruments()).not.toThrow();
    });

    it('declares at least one parameter per instrument', () => {
      for (const definition of BUILT_IN_INSTRUMENTS) {
        expect(definition.parameters.length).toBeGreaterThan(0);
      }
    });
  });

  /**
   * Behaviour every instrument must exhibit, run against each of them.
   *
   * This is the real test of whether the {@link Instrument} contract is honest: the
   * three modules share no signal-path code, so anything asserted here is a
   * property of the interface rather than of one implementation.
   */
  describe.each(BUILT_IN_INSTRUMENTS.map((definition) => [definition.id] as const))(
    'contract: %s',
    (definitionId) => {
      it('schedules sources at the note time, ahead of the audio clock', () => {
        const instrument = create(definitionId);
        instrument.play(note(60, 1, 2));

        const started = sources().filter((source) => source.startTime !== undefined);
        expect(started.length).toBeGreaterThan(0);
        expect(started.every((source) => source.startTime === 1)).toBe(true);
      });

      it('schedules a stop for every source it starts', () => {
        // A source left running is a permanent CPU leak and, for an oscillator, a
        // permanent tone.
        const instrument = create(definitionId);
        instrument.play(note(60));

        expect(sources().every((source) => source.stopTime !== undefined)).toBe(true);
      });

      it('stops sources only after the note has ended', () => {
        const instrument = create(definitionId);
        instrument.play(note(60, 1, 2));

        for (const source of sources()) {
          expect(source.stopTime ?? 0).toBeGreaterThan(1);
        }
      });

      it('brings the stop forward when a voice is cut short', () => {
        const instrument = create(definitionId);
        instrument.play(note(60, 1, 5));
        const before = sources().map((source) => source.stopTime ?? 0);

        instrument.allNotesOff(seconds(2));
        const after = sources().map((source) => source.stopTime ?? 0);

        expect(after.every((stop, index) => stop <= (before[index] ?? 0))).toBe(true);
        expect(Math.max(...after)).toBeLessThan(2.5);
      });

      it('responds immediately to its shared level control', () => {
        const instrument = create(definitionId);
        const output = instrument.output as unknown as FakeGainNode;

        instrument.parameters.set('level', -20);

        expect(output.gain.value).toBeCloseTo(dbToGain(-20), 6);
      });

      it('survives a double dispose and ignores notes afterwards', () => {
        const instrument = create(definitionId);
        instrument.dispose();

        expect(() => instrument.dispose()).not.toThrow();
        expect(() => instrument.play(note(60))).not.toThrow();
        expect(sources()).toHaveLength(0);
      });

      it('caps polyphony under a dense chord', () => {
        const instrument = create(definitionId);
        for (let pitch = 36; pitch < 96; pitch += 1) {
          instrument.play(note(pitch, 1, 3));
        }

        // Every voice must have been stopped or capped; nothing may run forever.
        expect(sources().every((source) => source.stopTime !== undefined)).toBe(true);
      });
    },
  );

  describe('PolySynth', () => {
    it('builds two oscillators per voice and detunes only the second', () => {
      const instrument = create('polySynth');
      instrument.parameters.set('detune', 12);
      instrument.play(note(69));

      const oscillators = fake.nodesOfKind('oscillator') as FakeOscillatorNode[];
      expect(oscillators).toHaveLength(2);
      // Both sit on the note's pitch; only B is offset, so the pitch centre holds.
      expect(oscillators[0]?.frequency.value).toBeCloseTo(440, 6);
      expect(oscillators[1]?.frequency.value).toBeCloseTo(440, 6);
      expect(oscillators[0]?.detune.value).toBe(0);
      expect(oscillators[1]?.detune.value).toBe(12);
    });

    it('selects waveforms from the enumerated parameter', () => {
      const instrument = create('polySynth');
      instrument.parameters.set('waveA', 0);
      instrument.parameters.set('waveB', 3);
      instrument.play(note(60));

      const oscillators = fake.nodesOfKind('oscillator') as FakeOscillatorNode[];
      expect(oscillators[0]?.type).toBe('sine');
      expect(oscillators[1]?.type).toBe('square');
    });

    it('sweeps the filter when the envelope amount is positive', () => {
      const instrument = create('polySynth');
      instrument.parameters.set('cutoff', 1000);
      instrument.parameters.set('filterEnv', 0.5);
      instrument.play(note(60));

      const filter = fake.nodesOfKind('biquadFilter')[0];
      const ramps = (filter as unknown as { frequency: FakeAudioParam }).frequency.valuesOf(
        'linearRampToValueAtTime',
      );
      // Up to the envelope peak, then back down to the base cutoff.
      expect(ramps[0] ?? 0).toBeGreaterThan(1000);
      expect(ramps[1]).toBeCloseTo(1000, 6);
    });

    it('leaves the cutoff static when the envelope amount is zero', () => {
      const instrument = create('polySynth');
      instrument.parameters.set('filterEnv', 0);
      instrument.play(note(60));

      const filter = fake.nodesOfKind('biquadFilter')[0];
      const frequency = (filter as unknown as { frequency: FakeAudioParam }).frequency;
      expect(frequency.valuesOf('linearRampToValueAtTime')).toEqual([]);
    });

    it('samples parameters per voice, so a later change does not alter a sounding note', () => {
      const instrument = create('polySynth');
      instrument.parameters.set('cutoff', 800);
      instrument.play(note(60, 1, 2));

      const firstFilter = fake.nodesOfKind('biquadFilter')[0] as unknown as {
        frequency: FakeAudioParam;
      };
      const scheduledCutoff = firstFilter.frequency.valuesOf('setValueAtTime')[0];

      instrument.parameters.set('cutoff', 5000);

      expect(scheduledCutoff).toBeCloseTo(800, 6);
      expect(firstFilter.frequency.valuesOf('setValueAtTime')[0]).toBeCloseTo(800, 6);
    });
  });

  describe('FmSynth', () => {
    it('wires the modulator into the carrier frequency, which is what makes it FM', () => {
      const instrument = create('fmSynth');
      instrument.play(note(60));

      const oscillators = fake.nodesOfKind('oscillator') as FakeOscillatorNode[];
      const [carrier, modulator] = oscillators;
      expect(carrier).toBeDefined();
      expect(modulator).toBeDefined();

      // modulator -> gain -> carrier.frequency
      const depth = [...(modulator?.outputs ?? [])][0];
      expect(depth).toBeDefined();
      const reachesCarrierFrequency = [...((depth as { outputs?: Set<unknown> })?.outputs ?? [])];
      expect(reachesCarrierFrequency).toContain(carrier?.frequency);
    });

    it('sets the modulator frequency as a ratio of the carrier', () => {
      const instrument = create('fmSynth');
      instrument.parameters.set('ratio', 3);
      instrument.play(note(69));

      const oscillators = fake.nodesOfKind('oscillator') as FakeOscillatorNode[];
      expect(oscillators[0]?.frequency.value).toBeCloseTo(440, 6);
      expect(oscillators[1]?.frequency.value).toBeCloseTo(1320, 6);
    });

    it('scales the modulation index with velocity', () => {
      const instrument = create('fmSynth');
      instrument.parameters.set('index', 1000);
      instrument.play(note(60, 1, 2, 0.5));

      // Gains in creation order: the instrument output, then the voice's mod depth.
      const modDepth = fake.nodesOfKind('gain')[1] as unknown as FakeGainNode | undefined;

      // Playing harder excites more sidebands, not merely a louder note — which is
      // what makes velocity on an FM patch read as expression rather than volume.
      expect(modDepth?.gain.valuesOf('setValueAtTime')[0]).toBeCloseTo(500, 6);
    });
  });

  describe('DrumKit', () => {
    it('maps General MIDI percussion pitches to drums', () => {
      expect(drumForPitch(midiNote(36))).toBe('kick');
      expect(drumForPitch(midiNote(38))).toBe('snare');
      expect(drumForPitch(midiNote(39))).toBe('clap');
      expect(drumForPitch(midiNote(42))).toBe('closedHat');
      expect(drumForPitch(midiNote(46))).toBe('openHat');
    });

    it('falls back by register rather than falling silent', () => {
      // A silent step is much harder to diagnose than a wrong-sounding one. Note
      // that the General MIDI map already covers 38–46 completely, so the reachable
      // fallbacks are the registers below and above it.
      expect(drumForPitch(midiNote(20))).toBe('kick');
      expect(drumForPitch(midiNote(37))).toBe('kick');
      expect(drumForPitch(midiNote(49))).toBe('closedHat');
      expect(drumForPitch(midiNote(100))).toBe('closedHat');
    });

    it('builds a pitched oscillator for the kick and noise for the hat', () => {
      const kit = create('drumKit');

      kit.play(note(36));
      expect(fake.nodesOfKind('oscillator').length).toBeGreaterThan(0);

      const beforeHat = fake.nodesOfKind('bufferSource').length;
      kit.play(note(42));
      expect(fake.nodesOfKind('bufferSource').length).toBeGreaterThan(beforeHat);
    });

    it('drops the kick pitch rather than holding a constant tone', () => {
      const kit = create('drumKit');
      kit.play(note(36));

      const osc = fake.nodesOfKind('oscillator')[0] as FakeOscillatorNode | undefined;
      const start = osc?.frequency.valuesOf('setValueAtTime')[0] ?? 0;
      const end = osc?.frequency.valuesOf('exponentialRampToValueAtTime')[0] ?? 0;

      expect(start).toBeGreaterThan(end);
    });

    it('ignores note length, because a struck drum has its own decay', () => {
      const kit = create('drumKit');
      kit.play(note(36, 1, 100));

      const osc = fake.nodesOfKind('oscillator')[0] as FakeOscillatorNode | undefined;
      expect(osc?.stopTime ?? 0).toBeLessThan(3);
    });
  });
});
