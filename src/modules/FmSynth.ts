/**
 * A two-operator FM synthesiser.
 *
 * One oscillator (the *modulator*) is wired into the frequency of another (the
 * *carrier*). That single connection produces a family of timbres subtractive
 * synthesis cannot reach — bells, electric pianos, metallic and glassy tones —
 * which is why it exists alongside {@link polySynthDefinition}.
 *
 * Two controls determine everything:
 *
 * - **Ratio.** The modulator's frequency as a multiple of the carrier's. Whole
 *   numbers give harmonic, pitched results; fractions give inharmonic, bell-like
 *   ones. This is the single most consequential parameter in FM.
 * - **Index.** How far the modulator deviates the carrier, in Hz. Zero is a plain
 *   sine; raising it adds sidebands, heard as increasing brightness and edge.
 *
 * The modulator has its own decay envelope, because a fixed index sounds static.
 * A bright attack settling into a pure tone is what a struck or plucked object
 * does, and it is most of what makes FM sound alive.
 *
 * Included primarily to demonstrate that the {@link Instrument} contract is not
 * shaped around subtractive synthesis: this module shares no signal-path code with
 * the polysynth, only the interface.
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

const TAIL_PADDING = 0.05;
const KILL_FADE = 0.015;

export const FM_SYNTH_PARAMETERS = [
  defineParameter({
    id: 'ratio',
    name: 'Mod Ratio',
    min: 0.25,
    max: 12,
    defaultValue: 2,
    step: 0.25,
  }),
  defineParameter({
    id: 'index',
    name: 'Mod Index',
    min: 0,
    max: 2000,
    defaultValue: 320,
    unit: 'Hz',
  }),
  defineParameter({
    id: 'modDecay',
    name: 'Mod Decay',
    min: 0.005,
    max: 4,
    defaultValue: 0.4,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({
    id: 'modSustain',
    name: 'Mod Sustain',
    min: 0,
    max: 1,
    defaultValue: 0.12,
  }),
  defineParameter({
    id: 'attack',
    name: 'Attack',
    min: 0.001,
    max: 4,
    defaultValue: 0.004,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({
    id: 'decay',
    name: 'Decay',
    min: 0.001,
    max: 4,
    defaultValue: 0.6,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({ id: 'sustain', name: 'Sustain', min: 0, max: 1, defaultValue: 0.25 }),
  defineParameter({
    id: 'release',
    name: 'Release',
    min: 0.001,
    max: 8,
    defaultValue: 0.5,
    unit: 's',
    curve: 'exponential',
  }),
  defineParameter({ id: 'level', name: 'Level', min: -40, max: 6, defaultValue: -10, unit: 'dB' }),
] as const;

interface FmVoiceSettings {
  readonly ratio: number;
  readonly index: number;
  readonly modDecay: number;
  readonly modSustain: number;
  readonly envelope: AdsrEnvelope;
}

class FmVoice implements Voice {
  readonly #carrier: OscillatorNode;
  readonly #modulator: OscillatorNode;
  readonly #modDepth: GainNode;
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
    settings: FmVoiceSettings,
  ) {
    const frequency = midiNoteToFrequency(pitch);

    this.#carrier = context.createOscillator();
    this.#modulator = context.createOscillator();
    this.#modDepth = context.createGain();
    this.#amp = context.createGain();

    this.#carrier.type = 'sine';
    this.#modulator.type = 'sine';
    this.#carrier.frequency.value = frequency;
    this.#modulator.frequency.value = frequency * settings.ratio;

    // The modulator drives the carrier's frequency *parameter*, not its input.
    // This is the whole of FM: an audio-rate signal added to a control value.
    this.#modulator.connect(this.#modDepth);
    this.#modDepth.connect(this.#carrier.frequency);
    this.#carrier.connect(this.#amp).connect(destination);

    // Index scales with velocity: playing harder makes the tone brighter, the way
    // striking an object harder excites more of its higher modes.
    const peakIndex = settings.index * Math.max(velocity, 0.05);
    this.#scheduleModulatorEnvelope(startTime, peakIndex, settings);
    scheduleAttack(this.#amp.gain, startTime, Math.max(velocity, 0.01), settings.envelope);

    const releaseStart = seconds(Math.max(endTime, startTime + 0.001));
    const releaseEnd = scheduleRelease(this.#amp.gain, releaseStart, settings.envelope);
    this.#stopTime = seconds(releaseEnd + TAIL_PADDING);

    this.#carrier.start(startTime);
    this.#modulator.start(startTime);
    this.#carrier.stop(this.#stopTime);
    this.#modulator.stop(this.#stopTime);

    const source = this.#carrier as OscillatorNode & {
      addEventListener?: (type: string, listener: () => void) => void;
    };
    source.addEventListener?.('ended', () => {
      for (const node of [this.#carrier, this.#modulator, this.#modDepth, this.#amp]) {
        node.disconnect();
      }
    });
  }

  kill(when: Seconds): void {
    if (this.#killed) {
      return;
    }
    this.#killed = true;

    const fadeEnd = seconds(when + KILL_FADE);
    setParamSmooth(this.#amp.gain, 0, when, KILL_FADE);

    if (fadeEnd < this.#stopTime) {
      this.#stopTime = fadeEnd;
      try {
        this.#carrier.stop(fadeEnd);
        this.#modulator.stop(fadeEnd);
      } catch {
        // Already stopped.
      }
    }
  }

  /** Decays the modulation depth from its peak to a sustained fraction of it. */
  #scheduleModulatorEnvelope(
    startTime: Seconds,
    peakIndex: number,
    settings: FmVoiceSettings,
  ): void {
    const depth = this.#modDepth.gain;
    depth.cancelScheduledValues(startTime);
    depth.setValueAtTime(peakIndex, startTime);
    // Linear rather than exponential: the target may legitimately be zero, which
    // an exponential ramp cannot express.
    depth.linearRampToValueAtTime(peakIndex * settings.modSustain, startTime + settings.modDecay);
  }
}

class FmSynth extends AbstractInstrument<FmVoice> {
  constructor(moduleContext: ModuleContext, options: ModuleOptions) {
    super('fmSynth', moduleContext, options, FM_SYNTH_PARAMETERS, 12);
    this.applyInitialValues();
  }

  protected override onParameterChange(id: string, value: number): void {
    if (id === 'level') {
      setParamSmooth(this.output.gain, dbToGain(value), this.now());
    }
  }

  protected override releaseTail(): number {
    return this.parameters.get('release') + TAIL_PADDING;
  }

  protected override createVoice(note: ScheduledNote): FmVoice {
    return new FmVoice(
      this.context,
      this.output,
      note.pitch,
      note.velocity,
      note.time,
      note.endTime,
      {
        ratio: this.parameters.get('ratio'),
        index: this.parameters.get('index'),
        modDecay: this.parameters.get('modDecay'),
        modSustain: this.parameters.get('modSustain'),
        envelope: {
          attack: this.parameters.get('attack'),
          decay: this.parameters.get('decay'),
          sustain: this.parameters.get('sustain'),
          release: this.parameters.get('release'),
        },
      },
    );
  }
}

/** Registry entry for the two-operator FM synth. */
export const fmSynthDefinition: InstrumentDefinition = {
  id: 'fmSynth',
  name: 'FM Synth',
  parameters: FM_SYNTH_PARAMETERS,
  create: (context, options) => new FmSynth(context, options),
};
