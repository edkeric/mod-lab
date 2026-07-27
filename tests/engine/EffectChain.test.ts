import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EffectChain } from '@/engine/EffectChain';
import { ParameterSet } from '@/engine/parameters';
import type { Effect } from '@/engine/types';

import { createTestContext, FakeAudioNode, type FakeAudioContext } from '../support/FakeAudioContext';

/** Views a Web Audio node as the fake behind it, for topology assertions. */
const asFake = (node: AudioNode): FakeAudioNode => node as unknown as FakeAudioNode;

interface TestEffect {
  readonly effect: Effect;
  readonly input: FakeAudioNode;
  readonly output: FakeAudioNode;
  readonly dispose: ReturnType<typeof vi.fn>;
}

/** A pass-through effect whose input and output can be tracked. */
function makeEffect(fake: FakeAudioContext, id: string): TestEffect {
  const input = fake.createGain();
  const output = fake.createGain();
  const dispose = vi.fn();

  // A real effect connects its own interior; the chain only wires the outside.
  // Without this the reachability assertions would be testing a broken stub.
  input.connect(output);

  return {
    effect: {
      id,
      definitionId: 'test',
      parameters: new ParameterSet([]),
      input: input as unknown as GainNode,
      output: output as unknown as GainNode,
      dispose,
    },
    input,
    output,
    dispose,
  };
}

describe('EffectChain', () => {
  let fake: FakeAudioContext;
  let chain: EffectChain;

  beforeEach(() => {
    const created = createTestContext();
    fake = created.fake;
    chain = new EffectChain(created.context);
  });

  const chainIn = (): FakeAudioNode => asFake(chain.input);
  const chainOut = (): FakeAudioNode => asFake(chain.output);

  describe('empty chain', () => {
    it('passes signal straight through', () => {
      expect(chainIn().outputs.has(chainOut())).toBe(true);
      expect(chain.size).toBe(0);
    });
  });

  describe('adding', () => {
    it('inserts a single effect between input and output', () => {
      const a = makeEffect(fake, 'a');
      chain.add(a.effect);

      expect(chainIn().outputs.has(a.input)).toBe(true);
      expect(a.output.outputs.has(chainOut())).toBe(true);
      // The direct passthrough must be gone, or the dry signal would double.
      expect(chainIn().outputs.has(chainOut())).toBe(false);
    });

    it('chains several in signal order', () => {
      const a = makeEffect(fake, 'a');
      const b = makeEffect(fake, 'b');
      const c = makeEffect(fake, 'c');
      chain.add(a.effect).add(b.effect).add(c.effect);

      expect(chainIn().outputs.has(a.input)).toBe(true);
      expect(a.output.outputs.has(b.input)).toBe(true);
      expect(b.output.outputs.has(c.input)).toBe(true);
      expect(c.output.outputs.has(chainOut())).toBe(true);
      expect(chain.effects.map((effect) => effect.id)).toEqual(['a', 'b', 'c']);
    });

    it('inserts at an explicit index', () => {
      const a = makeEffect(fake, 'a');
      const b = makeEffect(fake, 'b');
      const inserted = makeEffect(fake, 'mid');

      chain.add(a.effect).add(b.effect).add(inserted.effect, 1);

      expect(chain.effects.map((effect) => effect.id)).toEqual(['a', 'mid', 'b']);
      expect(a.output.outputs.has(inserted.input)).toBe(true);
      expect(inserted.output.outputs.has(b.input)).toBe(true);
    });

    it('clamps an out-of-range index instead of rejecting it', () => {
      // The usual caller is a drag gesture, where clamping is what a user expects.
      const a = makeEffect(fake, 'a');
      const b = makeEffect(fake, 'b');
      chain.add(a.effect).add(b.effect, 99);

      expect(chain.effects.map((effect) => effect.id)).toEqual(['a', 'b']);
    });

    it('refuses a duplicate id', () => {
      chain.add(makeEffect(fake, 'a').effect);
      expect(() => chain.add(makeEffect(fake, 'a').effect)).toThrow(/already in this chain/);
    });
  });

  describe('removing', () => {
    it('rewires around an effect removed from the middle', () => {
      const a = makeEffect(fake, 'a');
      const b = makeEffect(fake, 'b');
      const c = makeEffect(fake, 'c');
      chain.add(a.effect).add(b.effect).add(c.effect);

      expect(chain.remove('b')).toBe(true);

      expect(a.output.outputs.has(c.input)).toBe(true);
      expect(a.output.outputs.has(b.input)).toBe(false);
      expect(b.dispose).toHaveBeenCalledOnce();
    });

    it('restores the passthrough when the last effect goes', () => {
      const a = makeEffect(fake, 'a');
      chain.add(a.effect);
      chain.remove('a');

      expect(chainIn().outputs.has(chainOut())).toBe(true);
    });

    it('reports an unknown id without throwing', () => {
      expect(chain.remove('ghost')).toBe(false);
    });

    it('clears everything, disposing each effect', () => {
      const effects = ['a', 'b', 'c'].map((id) => makeEffect(fake, id));
      for (const entry of effects) {
        chain.add(entry.effect);
      }

      chain.clear();

      expect(chain.size).toBe(0);
      expect(chainIn().outputs.has(chainOut())).toBe(true);
      expect(effects.every((entry) => entry.dispose.mock.calls.length === 1)).toBe(true);
    });
  });

  describe('reordering', () => {
    it('moves an effect and rewires accordingly', () => {
      const a = makeEffect(fake, 'a');
      const b = makeEffect(fake, 'b');
      const c = makeEffect(fake, 'c');
      chain.add(a.effect).add(b.effect).add(c.effect);

      chain.move(2, 0);

      expect(chain.effects.map((effect) => effect.id)).toEqual(['c', 'a', 'b']);
      expect(chainIn().outputs.has(c.input)).toBe(true);
      expect(c.output.outputs.has(a.input)).toBe(true);
      expect(b.output.outputs.has(chainOut())).toBe(true);
    });

    it('treats a move onto itself as a no-op', () => {
      const a = makeEffect(fake, 'a');
      const b = makeEffect(fake, 'b');
      chain.add(a.effect).add(b.effect);

      chain.move(1, 1);
      expect(chain.effects.map((effect) => effect.id)).toEqual(['a', 'b']);
    });

    it('clamps out-of-range move indices', () => {
      const a = makeEffect(fake, 'a');
      const b = makeEffect(fake, 'b');
      chain.add(a.effect).add(b.effect);

      chain.move(-5, 99);
      expect(chain.effects.map((effect) => effect.id)).toEqual(['b', 'a']);
    });
  });

  describe('signal integrity', () => {
    it('keeps exactly one path from input to output at every size', () => {
      // A stale edge left by an incremental rewire would give the signal two
      // paths and a 6 dB jump — the bug the full rebuild exists to prevent.
      const entries = ['a', 'b', 'c', 'd'].map((id) => makeEffect(fake, id));

      for (const entry of entries) {
        chain.add(entry.effect);
        expect(chainIn().outputs.size).toBe(1);
        expect(chainIn().reaches(chainOut())).toBe(true);
      }

      for (const entry of entries) {
        chain.remove(entry.effect.id);
        expect(chainIn().outputs.size).toBe(1);
        expect(chainIn().reaches(chainOut())).toBe(true);
      }
    });
  });

  describe('lookup and teardown', () => {
    it('finds an effect by id', () => {
      const a = makeEffect(fake, 'a');
      chain.add(a.effect);

      expect(chain.find('a')).toBe(a.effect);
      expect(chain.find('nope')).toBeUndefined();
    });

    it('is inert after disposal', () => {
      const a = makeEffect(fake, 'a');
      chain.add(a.effect);
      chain.dispose();

      expect(a.dispose).toHaveBeenCalledOnce();
      expect(() => chain.dispose()).not.toThrow();
      expect(() => chain.add(makeEffect(fake, 'b').effect)).toThrow(/disposed/);
    });
  });
});
