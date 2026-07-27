/**
 * Deterministic pseudo-randomness.
 *
 * `Math.random()` cannot be used anywhere the result has to be reproducible, and in
 * a music application that is almost everywhere: a reverb tail, a noise buffer or a
 * "random" arpeggiator must sound the same every time a project is opened, or the
 * project is not really saved. Seeding also makes generated output assertable in
 * tests instead of merely plausible.
 *
 * Lives in `core` rather than `engine` because both the audio layer (noise, impulse
 * responses) and the sequencer (generative note sources) need it, and the sequencer
 * must not depend on Web Audio.
 */

/**
 * Creates a seeded generator returning values in [0, 1).
 *
 * Mulberry32: a single multiply-xorshift round. Not cryptographic and not intended
 * to be — it is fast, has a long enough period for audio use, and passes the
 * statistical tests that matter for noise (no audible periodicity, flat spectrum).
 */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A well-distributed integer hash.
 *
 * Used to derive an independent seed from an index, so that a generative source can
 * be a pure function of position on the timeline rather than of how many times it
 * has been called.
 */
export function hashInt(value: number): number {
  let hash = value | 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return (hash ^ (hash >>> 16)) >>> 0;
}
