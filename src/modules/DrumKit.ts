/**
 * A synthesised drum kit.
 *
 * Interesting because it interprets a note differently from every other
 * instrument: pitch selects *which drum* rather than which frequency, following
 * the General MIDI percussion map. Nothing in the {@link Instrument} contract had
 * to change to accommodate that — the contract says "here is a note", not "here is
 * a frequency" — which is the sort of thing that tells you an abstraction is drawn
 * in the right place.
 *
 * Each drum is a small synthesis recipe rather than a sample:
 *
 * - **Kick** — a sine whose pitch drops steeply. The drop is the entire sound; a
 *   fixed-pitch sine is a beep.
 * - **Snare** — filtered noise for the wires plus a short tuned body underneath.
 * - **Clap** — several closely spaced noise bursts, which is what makes it read as
 *   many hands rather than one.
 * - **Hats** — noise through a high-pass, distinguished only by decay length.
 * - **Toms** — a gentler pitch drop than the kick, tuned higher.
 *
 * Note lengths from the sequencer are ignored: a struck drum has its own decay and
 * does not sustain. This is deliberate, and it is why the module implements
 * `releaseTail` as a constant.
 */

import { seconds, type MidiNote, type ScheduledNote, type Seconds } from '@/core';
import {
  AbstractInstrument,
  createNoiseBuffer,
  dbToGain,
  defineParameter,
  MIN_GAIN,
  setParamSmooth,
  type InstrumentDefinition,
  type ModuleContext,
  type ModuleOptions,
  type Voice,
} from '@/engine';

/** The drums this kit can produce. */
export type DrumKind = 'kick' | 'snare' | 'clap' | 'closedHat' | 'openHat' | 'lowTom' | 'highTom';

/** Longest a drum can ring, used to size the voice pool's reclamation window. */
const MAX_DRUM_TAIL = 2.5;

const KILL_FADE = 0.01;

/**
 * General MIDI percussion mapping, restricted to the drums implemented here.
 *
 * Following the standard means patterns written for any drum machine land on
 * roughly the right sounds without translation.
 */
const GM_PERCUSSION = new Map<number, DrumKind>([
  [35, 'kick'],
  [36, 'kick'],
  [38, 'snare'],
  [40, 'snare'],
  [39, 'clap'],
  [41, 'lowTom'],
  [43, 'lowTom'],
  [45, 'lowTom'],
  [42, 'closedHat'],
  [44, 'closedHat'],
  [46, 'openHat'],
  [47, 'highTom'],
  [48, 'highTom'],
  [50, 'highTom'],
]);

/**
 * Chooses a drum for a note.
 *
 * Unmapped pitches fall back by register rather than falling silent: a pattern
 * written for a kit this one does not fully implement should still be audible, and
 * a silent step is much harder to diagnose than a wrong-sounding one.
 */
export function drumForPitch(pitch: MidiNote): DrumKind {
  const rounded = Math.round(pitch);
  const mapped = GM_PERCUSSION.get(rounded);
  if (mapped) {
    return mapped;
  }
  if (rounded < 38) {
    return 'kick';
  }
  if (rounded < 42) {
    return 'snare';
  }
  if (rounded < 47) {
    return 'lowTom';
  }
  return 'closedHat';
}

export const DRUM_KIT_PARAMETERS = [
  defineParameter({ id: 'level', name: 'Level', min: -40, max: 6, defaultValue: -6, unit: 'dB' }),
  defineParameter({
    id: 'decay',
    name: 'Decay',
    min: 0.25,
    max: 3,
    defaultValue: 1,
    unit: 'x',
    curve: 'exponential',
  }),
  defineParameter({
    id: 'tune',
    name: 'Tune',
    min: -12,
    max: 12,
    defaultValue: 0,
    unit: 'semitones',
  }),
  defineParameter({ id: 'snap', name: 'Snap', min: 0, max: 1, defaultValue: 0.6 }),
  defineParameter({
    id: 'tone',
    name: 'Tone',
    min: 500,
    max: 12000,
    defaultValue: 6500,
    unit: 'Hz',
    curve: 'exponential',
  }),
] as const;

interface DrumSettings {
  readonly decayScale: number;
  readonly tuneRatio: number;
  readonly snap: number;
  readonly tone: number;
  readonly noise: AudioBuffer;
}

/**
 * One drum hit.
 *
 * All nodes are created, scheduled and stopped inside the constructor; the voice
 * exists afterwards only so that it can be cut short if stolen.
 */
class DrumVoice implements Voice {
  readonly #nodes: AudioNode[] = [];
  readonly #sources: (OscillatorNode | AudioBufferSourceNode)[] = [];
  readonly #amp: GainNode;

  #stopTime: Seconds;
  #killed = false;

  constructor(
    context: BaseAudioContext,
    destination: AudioNode,
    kind: DrumKind,
    velocity: number,
    startTime: Seconds,
    settings: DrumSettings,
  ) {
    this.#amp = context.createGain();
    this.#amp.connect(destination);
    this.#nodes.push(this.#amp);

    const peak = Math.max(velocity, 0.05);
    const decay = this.#build(context, kind, startTime, peak, settings);
    this.#stopTime = seconds(startTime + decay + 0.05);

    for (const source of this.#sources) {
      source.start(startTime);
      source.stop(this.#stopTime);
    }

    const first = this.#sources[0] as
      | (AudioScheduledSourceNode & {
          addEventListener?: (type: string, listener: () => void) => void;
        })
      | undefined;
    first?.addEventListener?.('ended', () => {
      for (const node of this.#nodes) {
        node.disconnect();
      }
    });
  }

  kill(when: Seconds): void {
    if (this.#killed) {
      return;
    }
    this.#killed = true;
    setParamSmooth(this.#amp.gain, 0, when, KILL_FADE);

    const fadeEnd = seconds(when + KILL_FADE);
    if (fadeEnd < this.#stopTime) {
      this.#stopTime = fadeEnd;
      for (const source of this.#sources) {
        try {
          source.stop(fadeEnd);
        } catch {
          // Already stopped.
        }
      }
    }
  }

  /** Builds the recipe for `kind`, returning its decay length in seconds. */
  #build(
    context: BaseAudioContext,
    kind: DrumKind,
    startTime: Seconds,
    peak: number,
    settings: DrumSettings,
  ): number {
    switch (kind) {
      case 'kick':
        return this.#buildDrop(context, startTime, peak, settings, {
          from: 150 * settings.tuneRatio,
          to: 45 * settings.tuneRatio,
          pitchDecay: 0.06,
          decay: 0.42 * settings.decayScale,
        });

      case 'lowTom':
        return this.#buildDrop(context, startTime, peak, settings, {
          from: 220 * settings.tuneRatio,
          to: 110 * settings.tuneRatio,
          pitchDecay: 0.12,
          decay: 0.5 * settings.decayScale,
        });

      case 'highTom':
        return this.#buildDrop(context, startTime, peak, settings, {
          from: 400 * settings.tuneRatio,
          to: 220 * settings.tuneRatio,
          pitchDecay: 0.1,
          decay: 0.38 * settings.decayScale,
        });

      case 'snare':
        return this.#buildSnare(context, startTime, peak, settings);

      case 'clap':
        return this.#buildClap(context, startTime, peak, settings);

      case 'closedHat':
        return this.#buildHat(context, startTime, peak, settings, 0.06 * settings.decayScale);

      case 'openHat':
        return this.#buildHat(context, startTime, peak, settings, 0.42 * settings.decayScale);
    }
  }

  /** A sine with a falling pitch: kick and tom bodies. */
  #buildDrop(
    context: BaseAudioContext,
    startTime: Seconds,
    peak: number,
    _settings: DrumSettings,
    shape: { from: number; to: number; pitchDecay: number; decay: number },
  ): number {
    const osc = context.createOscillator();
    osc.type = 'sine';
    osc.connect(this.#amp);
    this.#register(osc);

    osc.frequency.setValueAtTime(shape.from, startTime);
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(shape.to, 20),
      startTime + shape.pitchDecay,
    );

    this.#decayGain(startTime, peak, shape.decay);
    return shape.decay;
  }

  /** Filtered noise for the wires, plus a tuned body for the drum itself. */
  #buildSnare(
    context: BaseAudioContext,
    startTime: Seconds,
    peak: number,
    settings: DrumSettings,
  ): number {
    const decay = 0.22 * settings.decayScale;

    const noise = context.createBufferSource();
    noise.buffer = settings.noise;
    const bandpass = context.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = settings.tone * 0.35;
    bandpass.Q.value = 0.8;
    const noiseGain = context.createGain();
    noiseGain.gain.value = 0.4 + settings.snap * 0.6;

    noise.connect(bandpass).connect(noiseGain).connect(this.#amp);
    this.#register(noise, bandpass, noiseGain);

    const body = context.createOscillator();
    body.type = 'triangle';
    body.frequency.value = 185 * settings.tuneRatio;
    const bodyGain = context.createGain();
    bodyGain.gain.value = 0.7 * (1 - settings.snap * 0.5);
    body.connect(bodyGain).connect(this.#amp);
    this.#register(body, bodyGain);

    this.#decayGain(startTime, peak, decay);
    return decay;
  }

  /**
   * Several noise bursts a few milliseconds apart.
   *
   * A single burst sounds like a snare rimshot. The multiple closely spaced
   * transients are what the ear interprets as several hands meeting.
   */
  #buildClap(
    context: BaseAudioContext,
    startTime: Seconds,
    peak: number,
    settings: DrumSettings,
  ): number {
    const decay = 0.3 * settings.decayScale;

    const noise = context.createBufferSource();
    noise.buffer = settings.noise;
    const bandpass = context.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = settings.tone * 0.25;
    bandpass.Q.value = 1.4;
    noise.connect(bandpass).connect(this.#amp);
    this.#register(noise, bandpass);

    const gain = this.#amp.gain;
    gain.cancelScheduledValues(startTime);
    gain.setValueAtTime(MIN_GAIN, startTime);

    const burstSpacing = 0.011;
    for (let burst = 0; burst < 3; burst += 1) {
      const at = startTime + burst * burstSpacing;
      gain.setValueAtTime(peak * (1 - burst * 0.2), at);
      gain.exponentialRampToValueAtTime(Math.max(peak * 0.15, MIN_GAIN), at + burstSpacing * 0.9);
    }
    gain.exponentialRampToValueAtTime(MIN_GAIN, startTime + decay);

    return decay;
  }

  /** High-passed noise; only the decay length separates closed from open. */
  #buildHat(
    context: BaseAudioContext,
    startTime: Seconds,
    peak: number,
    settings: DrumSettings,
    decay: number,
  ): number {
    const noise = context.createBufferSource();
    noise.buffer = settings.noise;
    const highpass = context.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = settings.tone;
    noise.connect(highpass).connect(this.#amp);
    this.#register(noise, highpass);

    this.#decayGain(startTime, peak, decay);
    return decay;
  }

  /** A percussive amplitude envelope: instant attack, exponential fall. */
  #decayGain(startTime: Seconds, peak: number, decay: number): void {
    const gain = this.#amp.gain;
    gain.cancelScheduledValues(startTime);
    gain.setValueAtTime(Math.max(peak, MIN_GAIN), startTime);
    gain.exponentialRampToValueAtTime(MIN_GAIN, startTime + Math.max(decay, 0.01));
  }

  /** Tracks nodes for teardown, and sources for start/stop scheduling. */
  #register(...nodes: AudioNode[]): void {
    for (const node of nodes) {
      this.#nodes.push(node);
      if ('start' in node && typeof (node as OscillatorNode).start === 'function') {
        this.#sources.push(node as OscillatorNode | AudioBufferSourceNode);
      }
    }
  }
}

class DrumKit extends AbstractInstrument<DrumVoice> {
  /** One shared noise buffer for every voice — regenerating it per hit is waste. */
  readonly #noise: AudioBuffer;

  constructor(moduleContext: ModuleContext, options: ModuleOptions) {
    super('drumKit', moduleContext, options, DRUM_KIT_PARAMETERS, 24);
    this.#noise = createNoiseBuffer(moduleContext.context, 1);
    this.applyInitialValues();
  }

  protected override onParameterChange(id: string, value: number): void {
    if (id === 'level') {
      setParamSmooth(this.output.gain, dbToGain(value), this.now());
    }
  }

  /**
   * Derived from the decay control, not from the note's length: a struck drum
   * rings for as long as it rings.
   *
   * Kept close to the true decay rather than padded to {@link MAX_DRUM_TAIL},
   * because an over-long reservation would make a fast hi-hat pattern exhaust the
   * pool and start stealing voices that are still audible.
   */
  protected override releaseTail(): number {
    return Math.min(0.6 * this.parameters.get('decay') + 0.1, MAX_DRUM_TAIL);
  }

  protected override createVoice(note: ScheduledNote): DrumVoice {
    return new DrumVoice(this.context, this.output, drumForPitch(note.pitch), note.velocity, note.time, {
      decayScale: this.parameters.get('decay'),
      tuneRatio: 2 ** (this.parameters.get('tune') / 12),
      snap: this.parameters.get('snap'),
      tone: this.parameters.get('tone'),
      noise: this.#noise,
    });
  }
}

/** Registry entry for the synthesised drum kit. */
export const drumKitDefinition: InstrumentDefinition = {
  id: 'drumKit',
  name: 'Drum Kit',
  parameters: DRUM_KIT_PARAMETERS,
  create: (context, options) => new DrumKit(context, options),
};
