import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ManualClock, ManualTicker, midiNote, Scheduler, seconds, Transport, beats } from '@/core';
import { AudioEngine } from '@/engine/AudioEngine';
import { registerBuiltInEffects } from '@/effects';
import { registerBuiltInInstruments } from '@/modules';

import {
  createTestContext,
  FakeAudioNode,
  type FakeAudioContext,
  type FakeGainNode,
} from '../support/FakeAudioContext';

const asFake = (node: AudioNode): FakeAudioNode => node as unknown as FakeAudioNode;

registerBuiltInInstruments();
registerBuiltInEffects();

describe('AudioEngine', () => {
  let fake: FakeAudioContext;
  let engine: AudioEngine;

  beforeEach(() => {
    const created = createTestContext();
    fake = created.fake;
    engine = new AudioEngine({ context: created.context });
  });

  describe('master bus', () => {
    it('routes master through the limiter to the destination', () => {
      // The limiter is protection, not an effect: without it a summed mix clips.
      expect(asFake(engine.master).outputs.has(asFake(engine.limiter))).toBe(true);
      expect(asFake(engine.limiter).outputs.has(fake.destination)).toBe(true);
    });

    it('configures the limiter to engage only near full scale', () => {
      expect(engine.limiter.threshold.value).toBe(-3);
      expect(engine.limiter.ratio.value).toBe(20);
    });

    it('ramps master volume and clamps it', () => {
      engine.setMasterVolumeDb(-6);
      expect(engine.masterVolumeDb).toBe(-6);

      engine.setMasterVolumeDb(999);
      expect(engine.masterVolumeDb).toBe(6);
      engine.setMasterVolumeDb(-999);
      expect(engine.masterVolumeDb).toBe(-60);
    });

    it('reports master volume changes', () => {
      const listener = vi.fn();
      engine.events.on('engine:masterVolume', listener);
      engine.setMasterVolumeDb(-12);

      expect(listener).toHaveBeenCalledWith({ db: -12 });
    });
  });

  describe('tracks', () => {
    it('creates a track and connects it to the master bus', () => {
      const track = engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });

      expect(asFake(track.output).outputs.has(asFake(engine.master))).toBe(true);
      expect(engine.tracks).toHaveLength(1);
      expect(engine.getTrack('lead')).toBe(track);
    });

    it('passes initial parameter values to the instrument', () => {
      const track = engine.createTrack({
        id: 'lead',
        instrumentId: 'polySynth',
        values: { cutoff: 440, sustain: 0.2 },
      });

      expect(track.instrument.parameters.get('cutoff')).toBe(440);
      expect(track.instrument.parameters.get('sustain')).toBe(0.2);
    });

    it('refuses a duplicate track id', () => {
      engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      expect(() => engine.createTrack({ id: 'lead', instrumentId: 'fmSynth' })).toThrow(
        /already exists/,
      );
    });

    it('reports an unknown instrument with the registered ones', () => {
      expect(() => engine.createTrack({ id: 'x', instrumentId: 'theremin' })).toThrow(
        /Unknown instrument "theremin".*polySynth/s,
      );
    });

    it('reports an unknown track with the existing ones', () => {
      engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      expect(() => engine.requireTrack('bass')).toThrow(/Unknown track "bass".*lead/s);
    });

    it('removes and disposes a track', () => {
      const track = engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      const dispose = vi.spyOn(track, 'dispose');

      expect(engine.removeTrack('lead')).toBe(true);
      expect(dispose).toHaveBeenCalledOnce();
      expect(engine.tracks).toHaveLength(0);
      expect(engine.removeTrack('lead')).toBe(false);
    });
  });

  describe('effects', () => {
    it('inserts a registered effect into a track chain', () => {
      const track = engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      const effect = engine.addEffect('lead', 'delay');

      expect(track.effects.effects).toContain(effect);
      expect(effect.definitionId).toBe('delay');
    });

    it('applies initial effect parameter values', () => {
      engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      const effect = engine.addEffect('lead', 'delay', { values: { feedback: 0.8 } });

      expect(effect.parameters.get('feedback')).toBe(0.8);
    });

    it('generates unique instance ids without randomness', () => {
      engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      const first = engine.addEffect('lead', 'delay');
      const second = engine.addEffect('lead', 'delay');

      expect(first.id).not.toBe(second.id);
    });

    it('reports an unknown effect id', () => {
      engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      expect(() => engine.addEffect('lead', 'flangerator')).toThrow(/Unknown effect/);
    });
  });

  describe('solo', () => {
    beforeEach(() => {
      engine.createTrack({ id: 'a', instrumentId: 'polySynth' });
      engine.createTrack({ id: 'b', instrumentId: 'polySynth' });
      engine.createTrack({ id: 'c', instrumentId: 'polySynth' });
    });

    it('suppresses every track except the soloed one', () => {
      engine.setSolo('b', true);

      expect(engine.requireTrack('a').isAudible).toBe(false);
      expect(engine.requireTrack('b').isAudible).toBe(true);
      expect(engine.requireTrack('c').isAudible).toBe(false);
    });

    it('supports soloing several tracks together', () => {
      engine.setSolo('a', true);
      engine.setSolo('c', true);

      expect(engine.requireTrack('a').isAudible).toBe(true);
      expect(engine.requireTrack('b').isAudible).toBe(false);
      expect(engine.requireTrack('c').isAudible).toBe(true);
    });

    it('restores everything when the last solo is released', () => {
      // Solo is modelled as suppression of others, so this falls out rather than
      // needing state to be remembered and put back.
      engine.setSolo('a', true);
      engine.setSolo('a', false);

      expect(engine.tracks.every((track) => track.isAudible)).toBe(true);
      expect(engine.soloedTrackIds).toEqual([]);
    });

    it('keeps a muted track silent even when soloed', () => {
      engine.requireTrack('a').setMuted(true);
      engine.setSolo('a', true);

      expect(engine.requireTrack('a').isAudible).toBe(false);
    });

    it('re-derives suppression when a soloed track is removed', () => {
      engine.setSolo('a', true);
      engine.removeTrack('a');

      expect(engine.tracks.every((track) => track.isAudible)).toBe(true);
    });

    it('applies existing solo state to a newly created track', () => {
      engine.setSolo('a', true);
      const late = engine.createTrack({ id: 'late', instrumentId: 'polySynth' });

      expect(late.isAudible).toBe(false);
    });
  });

  describe('scheduler routing', () => {
    function makeScheduler(): Scheduler {
      const clock = new ManualClock();
      const transport = new Transport({ clock, bpm: 120 });
      return new Scheduler({ clock, ticker: new ManualTicker(), transport });
    }

    it('delivers notes to the addressed track', () => {
      const track = engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      const play = vi.spyOn(track, 'play');
      const scheduler = makeScheduler();
      engine.connectScheduler(scheduler);

      scheduler.events.emit('scheduler:note', {
        trackId: 'lead',
        pitch: midiNote(60),
        velocity: 0.9,
        beat: beats(0),
        duration: beats(1),
        time: seconds(0.5),
        endTime: seconds(1),
      });

      expect(play).toHaveBeenCalledOnce();
    });

    it('reports a note for a track that no longer exists instead of throwing', () => {
      // Editing a project while it plays legitimately produces these, and an
      // exception here would surface inside the scheduler's dispatch loop.
      const scheduler = makeScheduler();
      engine.connectScheduler(scheduler);
      const dropped = vi.fn();
      engine.events.on('engine:noteDropped', dropped);

      expect(() =>
        scheduler.events.emit('scheduler:note', {
          trackId: 'deleted',
          pitch: midiNote(60),
          velocity: 0.9,
          beat: beats(0),
          duration: beats(1),
          time: seconds(0.5),
          endTime: seconds(1),
        }),
      ).not.toThrow();

      expect(dropped).toHaveBeenCalledWith({ trackId: 'deleted' });
    });

    it('stops routing once unsubscribed', () => {
      const track = engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      const play = vi.spyOn(track, 'play');
      const scheduler = makeScheduler();
      const unsubscribe = engine.connectScheduler(scheduler);
      unsubscribe();

      scheduler.events.emit('scheduler:note', {
        trackId: 'lead',
        pitch: midiNote(60),
        velocity: 0.9,
        beat: beats(0),
        duration: beats(1),
        time: seconds(0.5),
        endTime: seconds(1),
      });

      expect(play).not.toHaveBeenCalled();
    });
  });

  describe('teardown', () => {
    it('disposes every track and is safe to call twice', () => {
      const track = engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      const dispose = vi.spyOn(track, 'dispose');

      engine.dispose();
      engine.dispose();

      expect(dispose).toHaveBeenCalledOnce();
      expect(engine.tracks).toHaveLength(0);
    });

    it('refuses to build new tracks after disposal', () => {
      engine.dispose();
      expect(() => engine.createTrack({ id: 'x', instrumentId: 'polySynth' })).toThrow(/disposed/);
    });
  });

  describe('mixer controls', () => {
    it('mutes at the fader rather than by skipping playback', () => {
      // Unmuting mid-phrase should reveal a note already sounding, so mute is a
      // mixer state and playback continues regardless.
      const track = engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });
      const play = vi.spyOn(track.instrument, 'play');
      track.setMuted(true);

      track.play({
        trackId: 'lead',
        pitch: midiNote(60),
        velocity: 1,
        beat: beats(0),
        duration: beats(1),
        time: seconds(0),
        endTime: seconds(1),
      });

      expect(play).toHaveBeenCalledOnce();
      expect((track.output as unknown as FakeGainNode).gain.value).toBe(0);
    });

    it('clamps volume and pan', () => {
      const track = engine.createTrack({ id: 'lead', instrumentId: 'polySynth' });

      track.setVolumeDb(999);
      expect(track.volumeDb).toBe(6);
      track.setVolumeDb(-999);
      expect(track.volumeDb).toBe(-60);
      expect(track.isAudible).toBe(false);

      track.setPan(5);
      expect(track.pan).toBe(1);
      track.setPan(-5);
      expect(track.pan).toBe(-1);
    });
  });
});
