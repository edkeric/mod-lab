import { describe, expect, it, vi } from 'vitest';

import { defineParameter, ParameterSet } from '@/engine/parameters';

const cutoff = defineParameter({
  id: 'cutoff',
  name: 'Cutoff',
  min: 20,
  max: 20000,
  defaultValue: 1000,
  unit: 'Hz',
  curve: 'exponential',
});

const mix = defineParameter({ id: 'mix', name: 'Mix', min: 0, max: 1, defaultValue: 0.5 });

const wave = defineParameter({
  id: 'wave',
  name: 'Wave',
  min: 0,
  max: 2,
  defaultValue: 0,
  step: 1,
  choices: ['sine', 'saw', 'square'],
});

describe('defineParameter validation', () => {
  it('accepts a well-formed descriptor and freezes it', () => {
    expect(Object.isFrozen(mix)).toBe(true);
  });

  it('rejects an inverted or empty range', () => {
    expect(() =>
      defineParameter({ id: 'x', name: 'X', min: 10, max: 1, defaultValue: 5 }),
    ).toThrow(RangeError);
    expect(() => defineParameter({ id: 'x', name: 'X', min: 1, max: 1, defaultValue: 1 })).toThrow(
      RangeError,
    );
  });

  it('rejects a default outside the range', () => {
    expect(() =>
      defineParameter({ id: 'x', name: 'X', min: 0, max: 1, defaultValue: 2 }),
    ).toThrow(RangeError);
  });

  it('rejects an exponential curve over a range including zero', () => {
    // Exponential mapping needs a ratio between endpoints; zero has no ratio.
    expect(() =>
      defineParameter({ id: 'x', name: 'X', min: 0, max: 1, defaultValue: 0.5, curve: 'exponential' }),
    ).toThrow(RangeError);
  });

  it('rejects a non-finite range', () => {
    expect(() =>
      defineParameter({ id: 'x', name: 'X', min: 0, max: Number.POSITIVE_INFINITY, defaultValue: 1 }),
    ).toThrow(RangeError);
  });

  it('requires an enumerated range to index its choices exactly', () => {
    expect(() =>
      defineParameter({
        id: 'x',
        name: 'X',
        min: 0,
        max: 5,
        defaultValue: 0,
        choices: ['a', 'b'],
      }),
    ).toThrow(RangeError);
    expect(() =>
      defineParameter({ id: 'x', name: 'X', min: 0, max: 0, defaultValue: 0, choices: ['a'] }),
    ).toThrow(RangeError);
  });
});

describe('ParameterSet', () => {
  it('starts every parameter at its default', () => {
    const set = new ParameterSet([cutoff, mix]);
    expect(set.get('cutoff')).toBe(1000);
    expect(set.get('mix')).toBe(0.5);
  });

  it('applies initial values from a saved project', () => {
    const set = new ParameterSet([cutoff, mix], { cutoff: 500, mix: 0.9 });
    expect(set.get('cutoff')).toBe(500);
    expect(set.get('mix')).toBe(0.9);
  });

  it('ignores unknown ids in initial values', () => {
    // A project written by a newer build may mention parameters this one lacks;
    // losing one control beats refusing to open the file.
    expect(() => new ParameterSet([mix], { mix: 0.2, fromTheFuture: 3 })).not.toThrow();
  });

  it('rejects duplicate declarations', () => {
    expect(() => new ParameterSet([mix, mix])).toThrow(/Duplicate parameter/);
  });

  it('clamps writes into range', () => {
    const set = new ParameterSet([mix]);
    expect(set.set('mix', 5)).toBe(1);
    expect(set.set('mix', -5)).toBe(0);
  });

  it('refuses a non-finite write', () => {
    // A NaN reaching an AudioParam silences everything downstream, so it is
    // stopped at the boundary.
    const set = new ParameterSet([mix]);
    expect(() => set.set('mix', Number.NaN)).toThrow(RangeError);
    expect(() => set.set('mix', Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('reports unknown ids with the declared ones', () => {
    const set = new ParameterSet([mix]);
    expect(() => set.get('nope')).toThrow(/Unknown parameter "nope".*mix/s);
    expect(() => set.set('nope', 1)).toThrow(/Unknown parameter/);
  });

  it('emits only on an actual change', () => {
    const set = new ParameterSet([mix]);
    const listener = vi.fn();
    set.events.on('parameter:change', listener);

    set.set('mix', 0.8);
    // Same value again: no change, no event.
    set.set('mix', 0.8);
    // Both clamp to 1, so only the first of the pair is a change.
    set.set('mix', 40);
    set.set('mix', 41);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener.mock.calls[0]?.[0]).toEqual({ id: 'mix', value: 0.8, previous: 0.5 });
  });

  describe('normalised access', () => {
    it('maps a linear parameter proportionally', () => {
      const set = new ParameterSet([mix]);
      set.setNormalized('mix', 0.25);
      expect(set.get('mix')).toBeCloseTo(0.25);
      expect(set.getNormalized('mix')).toBeCloseTo(0.25);
    });

    it('maps an exponential parameter geometrically', () => {
      const set = new ParameterSet([cutoff]);

      set.setNormalized('cutoff', 0);
      expect(set.get('cutoff')).toBeCloseTo(20);

      set.setNormalized('cutoff', 1);
      expect(set.get('cutoff')).toBeCloseTo(20000);

      // The midpoint of an exponential control is the geometric mean, not the
      // arithmetic one — that is the whole reason the curve exists.
      set.setNormalized('cutoff', 0.5);
      expect(set.get('cutoff')).toBeCloseTo(Math.sqrt(20 * 20000), 4);
    });

    it('round-trips normalised positions on both curves', () => {
      const set = new ParameterSet([cutoff, mix]);
      for (const position of [0, 0.1, 0.33, 0.5, 0.75, 1]) {
        set.setNormalized('cutoff', position);
        expect(set.getNormalized('cutoff')).toBeCloseTo(position, 8);
        set.setNormalized('mix', position);
        expect(set.getNormalized('mix')).toBeCloseTo(position, 8);
      }
    });

    it('clamps a normalised position outside [0, 1]', () => {
      const set = new ParameterSet([mix]);
      set.setNormalized('mix', 4);
      expect(set.get('mix')).toBe(1);
      set.setNormalized('mix', -4);
      expect(set.get('mix')).toBe(0);
    });
  });

  describe('persistence', () => {
    it('round-trips a snapshot', () => {
      const set = new ParameterSet([cutoff, mix, wave]);
      set.set('cutoff', 440);
      set.set('mix', 0.1);
      set.set('wave', 2);

      const saved = set.snapshot();
      const restored = new ParameterSet([cutoff, mix, wave]);
      restored.restore(saved);

      expect(restored.snapshot()).toEqual(saved);
    });

    it('ignores unknown and non-finite entries when restoring', () => {
      const set = new ParameterSet([mix]);
      set.restore({ mix: 0.3, ghost: 1, broken: Number.NaN });
      expect(set.get('mix')).toBe(0.3);
    });

    it('returns to defaults on reset', () => {
      const set = new ParameterSet([cutoff, mix]);
      set.set('cutoff', 9000);
      set.set('mix', 0);
      set.reset();

      expect(set.snapshot()).toEqual({ cutoff: 1000, mix: 0.5 });
    });
  });

  describe('introspection', () => {
    it('exposes ids, descriptors and membership', () => {
      const set = new ParameterSet([cutoff, wave]);
      expect(set.ids).toEqual(['cutoff', 'wave']);
      expect(set.has('cutoff')).toBe(true);
      expect(set.has('nope')).toBe(false);
      expect(set.descriptor('wave').choices).toEqual(['sine', 'saw', 'square']);
    });

    it('keeps enumerated parameters numeric, so persistence needs no special case', () => {
      const set = new ParameterSet([wave]);
      set.set('wave', 1);
      expect(set.snapshot()).toEqual({ wave: 1 });
    });
  });
});
