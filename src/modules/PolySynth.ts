/**
 * A subtractive polyphonic synthesiser.
 *
 * The classic analogue signal path: two detuned oscillators into a resonant
 * low-pass filter, with independent envelopes for amplitude and cutoff. It is the
 * architecture behind most pads, basses and leads, and it makes a good reference
 * implementation of the {@link Instrument} contract.
 *
 * **Parameter timing.** Continuous controls are sampled when a voice is created,
 * not tracked live. Turning the cutoff knob therefore affects the *next* note
 * rather than every voice currently sounding. That is the behaviour of hardware
 * with per-voice analogue circuits, it costs far less than modulating every voice
 * on every change, and it makes each voice's automation independent — a
 * requirement for the release stage to be correct.
 *
 * Output level is the exception: it is a single node the whole instrument shares,
 * so it responds immediately.
 */

import {
  midiNoteToFrequency,
  seconds,
  type MidiNote,
  type ScheduledNote,
  type Seconds,
} from '@/core';
import {
  AbstractInstrument,
  dbToGain,
  defineParameter,
  scheduleAttack,
  scheduleRelease,
  setParamSmooth,
  type AdsrEnvelope,
  type InstrumentDefinition,
  type ModuleContext,
  type ModuleOptions,
  type Voice,
} from '@/engine';

/** Oscillator shapes offered, in the order the `waveA`/`waveB` values index them. */
export const WAVEFORMS = ['sine', 'triangle', 'sawtooth', 'square'] as const;

export type Waveform = (typeof WAVEFORMS)[number];

/** Extra time after the release ramp before nodes are stopped, in seconds. */
const TAIL_PADDING = 0.05;

/** Fade applied when a voice is stolen — long enough to avoid a click. */
const KILL_FADE = 0.015;

/** Highest cutoff the filter envelope may reach, in Hz. */
const MAX_CUTOFF = 18000;

export const POLY_SYNTH_PARAMETERS = [
  defineParameter({
    id: 'waveA',
    name: 'Osc A Wave',
    min: 0,
    max: WAVEFORMS.length - 1,
    defaultValue: 2,
    step: 1,
    choices: WAVEFORMS,
  }),
  defineParameter({
    id: 'waveB',
    name: 'Osc B Wave',
    min: 0,
    max: WAVEFORMS.length - 1,
    defaultValue: 1,
    step: 1,
    choices: WAVEFORMS,
  }),
  defineParameter({
    id: 'oscMix',
    name: 'Osc Mix',
    min: 0,
    max: 1,
    defaultValue: 0.4,
  }),
  defineParameter({
    id: 'detune',
    name: 'Detune',
    min: -50,
    max: 50,
    defaultValue: 9,
    unit: 'cents',
  }),
  defineParameter({
    id: 'cutoff',
    name: 'Cutoff',
    min: 30,
    max: MAX_CUTOFF,
    defaultValue: 1800,
    unit: 'Hz',
    curve: 'exponential',
  }),
  defineParameter({ id: 'resonance', name: 'Resonance', min: 0.1, max: 20, defaultValue: 2 }),
  defineParameter({
    id: 'filterEnv',
    name: 'Filter Env',
    min: 0,
    max: 1,
    defaultValue: 0.45,
    unit: 'octaves/4',
  }),
  defineParameter({
    id: 'attack',
    name: 'Attack',
    min: 0.001,
    max: 4,
    defaultValue: 0.01,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({
    id: 'decay',
    name: 'Decay',
    min: 0.001,
    max: 4,
    defaultValue: 0.25,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({ id: 'sustain', name: 'Sustain', min: 0, max: 1, defaultValue: 0.65 }),
  defineParameter({
    id: 'release',
    name: 'Release',
    min: 0.001,
    max: 8,
    defaultValue: 0.35,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({
    id: 'level',
    name: 'Level',
    min: -40,
    max: 6,
    defaultValue: -8,
    unit: 'dB',
  }),
] as const;

/** Everything one voice needs, sampled at allocation time. */
interface VoiceSettings {
  readonly waveA: Waveform;
  readonly waveB: Waveform;
  readonly oscMix: number;
  readonly detune: number;
  readonly cutoff: number;
  readonly resonance: number;
  readonly filterEnv: number;
  readonly envelope: AdsrEnvelope;
}

/**
 * One sounding note: two oscillators, a filter and an amplifier.
 *
 * The entire lifetime is scheduled up front — attack, decay, release and the stop
 * of both oscillators — so nothing depends on JavaScript running at the right
 * moment. Only stealing intervenes later.
 */
class PolyVoice implements Voice {
  readonly #oscA: OscillatorNode;
  readonly #oscB: OscillatorNode;
  readonly #mixA: GainNode;
  readonly #mixB: GainNode;
  readonly #filter: BiquadFilterNode;
  readonly #amp: GainNode;

  #stopTime: Seconds;
  #killed = false;

  constructor(
    context: BaseAudioContext,
    destination: AudioNode,
    pitch: MidiNote,
    velocity: number,
    startTime: Seconds,
    endTime: Seconds,
    settings: VoiceSettings,
  ) {
    const frequency = midiNoteToFrequency(pitch);

    this.#oscA = context.createOscillator();
    this.#oscB = context.createOscillator();
    this.#mixA = context.createGain();
    this.#mixB = context.createGain();
    this.#filter = context.createBiquadFilter();
    this.#amp = context.createGain();

    this.#oscA.type = settings.waveA;
    this.#oscB.type = settings.waveB;
    this.#oscA.frequency.value = frequency;
    this.#oscB.frequency.value = frequency;
    // Only the second oscillator is detuned, so the note's pitch centre stays put
    // while the pair beats against each other.
    this.#oscB.detune.value = settings.detune;

    this.#mixA.gain.value = 1 - settings.oscMix;
    this.#mixB.gain.value = settings.oscMix;

    this.#filter.type = 'lowpass';
    this.#filter.Q.value = settings.resonance;

    this.#oscA.connect(this.#mixA).connect(this.#filter);
    this.#oscB.connect(this.#mixB).connect(this.#filter);
    this.#filter.connect(this.#amp).connect(destination);

    this.#scheduleFilterEnvelope(startTime, settings);
    // Velocity scales the envelope peak rather than a separate gain stage, so a
    // quiet note is also a darker note once the filter envelope is involved —
    // which is what makes velocity feel expressive rather than merely loud.
    scheduleAttack(this.#amp.gain, startTime, Math.max(velocity, 0.01), settings.envelope);

    const releaseStart = seconds(Math.max(endTime, startTime + 0.001));
    const releaseEnd = scheduleRelease(this.#amp.gain, releaseStart, settings.envelope);
    this.#stopTime = seconds(releaseEnd + TAIL_PADDING);

    this.#oscA.start(startTime);
    this.#oscB.start(startTime);
    this.#oscA.stop(this.#stopTime);
    this.#oscB.stop(this.#stopTime);

    this.#onStopped(() => {
      this.#teardown();
    });
  }

  /** Cuts the voice short with a brief fade, then stops its oscillators. */
  kill(when: Seconds): void {
    if (this.#killed) {
      return;
    }
    this.#killed = true;

    const fadeEnd = seconds(when + KILL_FADE);
    setParamSmooth(this.#amp.gain, 0, when, KILL_FADE);

    // Only ever bring the stop time forward. Rescheduling a stop later than the
    // one already set is a no-op in Web Audio, and asking for an earlier stop than
    // "now" throws.
    if (fadeEnd < this.#stopTime) {
      this.#stopTime = fadeEnd;
      try {
        this.#oscA.stop(fadeEnd);
        this.#oscB.stop(fadeEnd);
      } catch {
        // Already stopped — nothing to cut short.
      }
    }
  }

  /**
   * Sweeps the cutoff up on attack and back down on decay.
   *
   * `filterEnv` is expressed in quarter-octaves so the control's full travel spans
   * four octaves, which covers everything from a subtle movement to a dramatic
   * sweep without the knob feeling dead at one end.
   */
  #scheduleFilterEnvelope(startTime: Seconds, settings: VoiceSettings): void {
    const { cutoff, filterEnv, envelope } = settings;
    const peak = Math.min(cutoff * 2 ** (filterEnv * 4), MAX_CUTOFF);
    const frequency = this.#filter.frequency;

    frequency.cancelScheduledValues(startTime);
    frequency.setValueAtTime(cutoff, startTime);

    if (filterEnv > 0) {
      const attackEnd = startTime + Math.max(envelope.attack, 0.001);
      frequency.linearRampToValueAtTime(peak, attackEnd);
      frequency.linearRampToValueAtTime(cutoff, attackEnd + Math.max(envelope.decay, 0.001));
    }
  }

  /** Registers a stop handler, tolerating contexts without event support. */
  #onStopped(handler: () => void): void {
    const source = this.#oscA as OscillatorNode & {
      addEventListener?: (type: string, listener: () => void) => void;
    };
    if (typeof source.addEventListener === 'function') {
      source.addEventListener('ended', handler);
    }
  }

  /** Disconnects every node so the graph does not accumulate dead branches. */
  #teardown(): void {
    for (const node of [this.#oscA, this.#oscB, this.#mixA, this.#mixB, this.#filter, this.#amp]) {
      node.disconnect();
    }
  }
}

class PolySynth extends AbstractInstrument<PolyVoice> {
  constructor(moduleContext: ModuleContext, options: ModuleOptions) {
    super('polySynth', moduleContext, options, POLY_SYNTH_PARAMETERS, 16);
    this.applyInitialValues();
  }

  protected override onParameterChange(id: string, value: number): void {
    // Only the shared output stage is live; per-voice controls are sampled at
    // allocation. See the note on the class.
    if (id === 'level') {
      setParamSmooth(this.output.gain, dbToGain(value), this.now());
    }
  }

  protected override releaseTail(): number {
    return this.parameters.get('release') + TAIL_PADDING;
  }

  protected override createVoice(note: ScheduledNote): PolyVoice {
    return new PolyVoice(
      this.context,
      this.output,
      note.pitch,
      note.velocity,
      note.time,
      note.endTime,
      this.#settings(),
    );
  }

  /** Samples the current parameter values for one voice. */
  #settings(): VoiceSettings {
    const parameters = this.parameters;
    return {
      // Rounded because an enumerated parameter is still stored as a number, and
      // automation or a restored project may land between two indices.
      waveA: WAVEFORMS[Math.round(parameters.get('waveA'))] ?? 'sawtooth',
      waveB: WAVEFORMS[Math.round(parameters.get('waveB'))] ?? 'triangle',
      oscMix: parameters.get('oscMix'),
      detune: parameters.get('detune'),
      cutoff: parameters.get('cutoff'),
      resonance: parameters.get('resonance'),
      filterEnv: parameters.get('filterEnv'),
      envelope: {
        attack: parameters.get('attack'),
        decay: parameters.get('decay'),
        sustain: parameters.get('sustain'),
        release: parameters.get('release'),
      },
    };
  }
}

/** Registry entry for the subtractive polysynth. */
export const polySynthDefinition: InstrumentDefinition = {
  id: 'polySynth',
  name: 'Poly Synth',
  parameters: POLY_SYNTH_PARAMETERS,
  create: (context, options) => new PolySynth(context, options),
};
