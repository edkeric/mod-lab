/**
 * Polyphony management: allocation, reclamation and voice stealing.
 *
 * A polyphonic synth cannot have unlimited voices. Each one is a handful of
 * oscillators, filters and gain nodes, and a busy pattern will happily ask for
 * hundreds — at which point the audio thread runs out of budget and the output
 * crackles. So voices are capped, and the interesting question is what to do when
 * the cap is reached.
 *
 * The policy here, in order:
 *
 * 1. **Same-pitch retrigger.** A note already sounding at that pitch is cut and
 *    replaced. Stacking two copies of one pitch doubles its amplitude and sounds
 *    like a mistake, not like polyphony.
 * 2. **Steal the voice closest to finishing.** The one whose release ends soonest
 *    is the least audible thing to interrupt.
 * 3. **Break ties by age.** Oldest first, so a held chord does not lose the same
 *    voice repeatedly.
 *
 * The pool is generic over the voice type and knows nothing about audio nodes: it
 * only needs to be able to cut a voice short. That keeps the allocation policy —
 * the part with the tricky logic — testable without an audio context.
 */

import { EventBus, type MidiNote, type Seconds } from '@/core';

/** The minimum a pooled voice must support. */
export interface Voice {
  /**
   * Cuts the voice short at `when`.
   *
   * Implementations should fade over a few milliseconds rather than stopping
   * abruptly; an instant amplitude jump to zero is an audible click.
   */
  kill(when: Seconds): void;
}

/** Bookkeeping for one sounding voice. */
export interface VoiceAllocation<TVoice extends Voice> {
  readonly voice: TVoice;
  readonly pitch: MidiNote;
  readonly startTime: Seconds;
  /** When the voice has finished sounding and may be reclaimed. */
  readonly endTime: Seconds;
  /** Monotonic allocation counter, used to break stealing ties by age. */
  readonly serial: number;
}

export interface VoicePoolEvents extends Record<string, unknown> {
  'voice:allocated': { pitch: MidiNote; active: number };
  'voice:stolen': { pitch: MidiNote; stolenPitch: MidiNote; active: number };
  'voice:retriggered': { pitch: MidiNote };
}

export interface VoicePoolOptions {
  /** Hard cap on simultaneously sounding voices. */
  readonly maxVoices?: number;
}

const DEFAULT_MAX_VOICES = 16;

export class VoicePool<TVoice extends Voice> {
  readonly events = new EventBus<VoicePoolEvents>();

  readonly maxVoices: number;

  #allocations: VoiceAllocation<TVoice>[] = [];
  #nextSerial = 0;

  constructor(options: VoicePoolOptions = {}) {
    this.maxVoices = options.maxVoices ?? DEFAULT_MAX_VOICES;
    if (!Number.isInteger(this.maxVoices) || this.maxVoices < 1) {
      throw new RangeError(`maxVoices must be a positive integer, received ${this.maxVoices}`);
    }
  }

  get activeCount(): number {
    return this.#allocations.length;
  }

  /** Currently tracked allocations, oldest first. */
  get allocations(): readonly VoiceAllocation<TVoice>[] {
    return [...this.#allocations];
  }

  /**
   * Reserves a voice for `pitch` and returns it.
   *
   * `create` is called only once a slot is available, so an implementation never
   * builds audio nodes that are immediately discarded. Because scheduling happens
   * ahead of time, `startTime` is in the future and is used as "now" for
   * reclamation — reclaiming against the wall clock would keep voices that have
   * already finished by the time this note sounds.
   */
  allocate(
    pitch: MidiNote,
    startTime: Seconds,
    endTime: Seconds,
    create: () => TVoice,
  ): TVoice {
    this.reclaimFinished(startTime);

    const samePitch = this.#allocations.findIndex((allocation) => allocation.pitch === pitch);
    if (samePitch !== -1) {
      const existing = this.#allocations[samePitch];
      if (existing) {
        existing.voice.kill(startTime);
        this.#allocations.splice(samePitch, 1);
        this.events.emit('voice:retriggered', { pitch });
      }
    }

    if (this.#allocations.length >= this.maxVoices) {
      const victim = this.#selectVictim();
      if (victim) {
        victim.voice.kill(startTime);
        this.#allocations = this.#allocations.filter((allocation) => allocation !== victim);
        this.events.emit('voice:stolen', {
          pitch,
          stolenPitch: victim.pitch,
          active: this.#allocations.length,
        });
      }
    }

    const voice = create();
    this.#allocations.push({
      voice,
      pitch,
      startTime,
      endTime,
      serial: this.#nextSerial++,
    });
    this.events.emit('voice:allocated', { pitch, active: this.#allocations.length });
    return voice;
  }

  /**
   * Drops allocations whose voices have finished sounding by `now`.
   *
   * Finished voices are not killed — they ended on their own and their nodes are
   * cleaned up by the module's own `ended` handling. This only releases the slot.
   */
  reclaimFinished(now: Seconds): number {
    const before = this.#allocations.length;
    this.#allocations = this.#allocations.filter((allocation) => allocation.endTime > now);
    return before - this.#allocations.length;
  }

  /** Cuts every sounding voice at `when`. Used on stop and on panic. */
  killAll(when: Seconds): void {
    for (const allocation of this.#allocations) {
      allocation.voice.kill(when);
    }
    this.#allocations = [];
  }

  /** Whether a voice is currently allocated for `pitch`. */
  isSounding(pitch: MidiNote): boolean {
    return this.#allocations.some((allocation) => allocation.pitch === pitch);
  }

  /**
   * Picks the voice to sacrifice: the one finishing soonest, oldest on a tie.
   *
   * Returns `undefined` only when nothing is allocated, which the caller has
   * already ruled out.
   */
  #selectVictim(): VoiceAllocation<TVoice> | undefined {
    let victim: VoiceAllocation<TVoice> | undefined;

    for (const allocation of this.#allocations) {
      if (!victim) {
        victim = allocation;
        continue;
      }
      if (allocation.endTime < victim.endTime) {
        victim = allocation;
      } else if (allocation.endTime === victim.endTime && allocation.serial < victim.serial) {
        victim = allocation;
      }
    }
    return victim;
  }
}
