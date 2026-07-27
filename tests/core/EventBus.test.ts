import { describe, expect, it, vi } from 'vitest';

import { EventBus } from '@/core/EventBus';

interface TestEvents extends Record<string, unknown> {
  ping: { value: number };
  pong: { label: string };
}

describe('EventBus', () => {
  it('delivers payloads to subscribed listeners', () => {
    const bus = new EventBus<TestEvents>();
    const received: number[] = [];

    bus.on('ping', ({ value }) => received.push(value));
    bus.emit('ping', { value: 1 });
    bus.emit('ping', { value: 2 });

    expect(received).toEqual([1, 2]);
  });

  it('does not cross-deliver between event names', () => {
    const bus = new EventBus<TestEvents>();
    const onPong = vi.fn();

    bus.on('pong', onPong);
    bus.emit('ping', { value: 1 });

    expect(onPong).not.toHaveBeenCalled();
  });

  it('detaches via the returned unsubscribe function', () => {
    const bus = new EventBus<TestEvents>();
    const listener = vi.fn();

    const unsubscribe = bus.on('ping', listener);
    bus.emit('ping', { value: 1 });
    unsubscribe();
    bus.emit('ping', { value: 2 });

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('treats a repeated unsubscribe as a no-op', () => {
    const bus = new EventBus<TestEvents>();
    const unsubscribe = bus.on('ping', vi.fn());

    unsubscribe();
    expect(() => unsubscribe()).not.toThrow();
    expect(bus.listenerCount()).toBe(0);
  });

  it('fires a once-listener exactly one time', () => {
    const bus = new EventBus<TestEvents>();
    const listener = vi.fn();

    bus.once('ping', listener);
    bus.emit('ping', { value: 1 });
    bus.emit('ping', { value: 2 });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(bus.listenerCount('ping')).toBe(0);
  });

  it('contains a throwing listener so later listeners still run', () => {
    const reportError = vi.fn();
    const bus = new EventBus<TestEvents>(reportError);
    const survivor = vi.fn();

    bus.on('ping', () => {
      throw new Error('listener exploded');
    });
    bus.on('ping', survivor);

    expect(() => bus.emit('ping', { value: 1 })).not.toThrow();
    expect(survivor).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledOnce();
    expect(reportError.mock.calls[0]?.[1]).toBe('ping');
  });

  it('tolerates unsubscribing during dispatch', () => {
    const bus = new EventBus<TestEvents>();
    const calls: string[] = [];

    const off = bus.on('ping', () => {
      calls.push('first');
      off();
    });
    bus.on('ping', () => calls.push('second'));

    bus.emit('ping', { value: 1 });
    bus.emit('ping', { value: 2 });

    expect(calls).toEqual(['first', 'second', 'second']);
  });

  it('counts listeners per event and in total', () => {
    const bus = new EventBus<TestEvents>();
    bus.on('ping', vi.fn());
    bus.on('ping', vi.fn());
    bus.on('pong', vi.fn());

    expect(bus.listenerCount('ping')).toBe(2);
    expect(bus.listenerCount('pong')).toBe(1);
    expect(bus.listenerCount()).toBe(3);
  });

  it('clears one event or all of them', () => {
    const bus = new EventBus<TestEvents>();
    bus.on('ping', vi.fn());
    bus.on('pong', vi.fn());

    bus.clear('ping');
    expect(bus.listenerCount('ping')).toBe(0);
    expect(bus.listenerCount('pong')).toBe(1);

    bus.clear();
    expect(bus.listenerCount()).toBe(0);
  });
});
