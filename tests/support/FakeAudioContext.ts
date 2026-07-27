/**
 * A minimal Web Audio stand-in for tests.
 *
 * Node has no Web Audio, and headless browser runners are slow and awkward to
 * assert against. This fake implements only the surface ModuLab actually uses, and
 * — crucially — *records* what happened: which nodes were connected to which, what
 * automation was scheduled on each parameter, when sources were started and
 * stopped.
 *
 * That turns questions which would otherwise need a human listening into ordinary
 * assertions: does the effect chain rewire correctly when an effect is removed from
 * the middle, does a stolen voice really get its oscillators stopped early, does a
 * muted track's fader reach zero.
 *
 * It is a test double, not an emulator: nothing here produces or processes audio.
 * The engine is structured so that the parts worth testing are the graph topology
 * and the scheduling, both of which are observable from outside.
 */

/** One scheduled automation call on a parameter. */
export interface AutomationEvent {
  readonly type:
    | 'setValueAtTime'
    | 'linearRampToValueAtTime'
    | 'exponentialRampToValueAtTime'
    | 'setTargetAtTime'
    | 'cancelScheduledValues'
    | 'cancelAndHoldAtTime';
  readonly value: number;
  readonly time: number;
}

export class FakeAudioParam {
  value: number;

  /** Every automation call, in order. */
  readonly automation: AutomationEvent[] = [];

  constructor(value = 0) {
    this.value = value;
  }

  setValueAtTime(value: number, time: number): this {
    this.automation.push({ type: 'setValueAtTime', value, time });
    this.value = value;
    return this;
  }

  linearRampToValueAtTime(value: number, time: number): this {
    this.automation.push({ type: 'linearRampToValueAtTime', value, time });
    this.value = value;
    return this;
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    if (value === 0) {
      // Mirrors the real API, which rejects a zero target. Tests should catch this
      // the same way a browser would.
      throw new RangeError('exponentialRampToValueAtTime cannot ramp to zero');
    }
    this.automation.push({ type: 'exponentialRampToValueAtTime', value, time });
    this.value = value;
    return this;
  }

  setTargetAtTime(value: number, time: number, _timeConstant: number): this {
    this.automation.push({ type: 'setTargetAtTime', value, time });
    this.value = value;
    return this;
  }

  cancelScheduledValues(time: number): this {
    this.automation.push({ type: 'cancelScheduledValues', value: this.value, time });
    return this;
  }

  cancelAndHoldAtTime(time: number): this {
    this.automation.push({ type: 'cancelAndHoldAtTime', value: this.value, time });
    return this;
  }

  /** Values passed to a given automation type, for concise assertions. */
  valuesOf(type: AutomationEvent['type']): number[] {
    return this.automation.filter((event) => event.type === type).map((event) => event.value);
  }
}

export class FakeAudioNode {
  readonly kind: string;

  /** Nodes and parameters this node is currently connected to. */
  readonly outputs = new Set<FakeAudioNode | FakeAudioParam>();

  /** How many times disconnect() has been called, for teardown assertions. */
  disconnectCount = 0;

  readonly #listeners = new Map<string, (() => void)[]>();

  constructor(kind: string) {
    this.kind = kind;
  }

  connect<TTarget extends FakeAudioNode | FakeAudioParam>(target: TTarget): TTarget {
    this.outputs.add(target);
    return target;
  }

  disconnect(target?: FakeAudioNode | FakeAudioParam): void {
    this.disconnectCount += 1;
    if (target === undefined) {
      this.outputs.clear();
      return;
    }
    this.outputs.delete(target);
  }

  addEventListener(type: string, listener: () => void): void {
    const existing = this.#listeners.get(type) ?? [];
    existing.push(listener);
    this.#listeners.set(type, existing);
  }

  /** Fires the `ended` handlers, as the real API does when a source stops. */
  fireEnded(): void {
    for (const listener of this.#listeners.get('ended') ?? []) {
      listener();
    }
  }

  /** Whether this node reaches `target` through any number of connections. */
  reaches(target: FakeAudioNode | FakeAudioParam, seen = new Set<FakeAudioNode>()): boolean {
    if (seen.has(this)) {
      return false;
    }
    seen.add(this);

    for (const output of this.outputs) {
      if (output === target) {
        return true;
      }
      if (output instanceof FakeAudioNode && output.reaches(target, seen)) {
        return true;
      }
    }
    return false;
  }
}

/** A source node, recording when it was told to start and stop. */
export class FakeSourceNode extends FakeAudioNode {
  startTime: number | undefined;
  stopTime: number | undefined;
  buffer: unknown = null;

  start(when = 0): void {
    this.startTime = when;
  }

  stop(when = 0): void {
    if (this.stopTime !== undefined && when > this.stopTime) {
      // The real API ignores a stop scheduled later than one already set.
      return;
    }
    this.stopTime = when;
  }
}

export class FakeOscillatorNode extends FakeSourceNode {
  type = 'sine';
  readonly frequency = new FakeAudioParam(440);
  readonly detune = new FakeAudioParam(0);

  constructor() {
    super('oscillator');
  }
}

export class FakeBufferSourceNode extends FakeSourceNode {
  readonly playbackRate = new FakeAudioParam(1);

  constructor() {
    super('bufferSource');
  }
}

export class FakeGainNode extends FakeAudioNode {
  readonly gain = new FakeAudioParam(1);

  constructor() {
    super('gain');
  }
}

export class FakeBiquadFilterNode extends FakeAudioNode {
  type = 'lowpass';
  readonly frequency = new FakeAudioParam(350);
  readonly Q = new FakeAudioParam(1);
  readonly gain = new FakeAudioParam(0);
  readonly detune = new FakeAudioParam(0);

  constructor() {
    super('biquadFilter');
  }
}

export class FakeDelayNode extends FakeAudioNode {
  readonly delayTime = new FakeAudioParam(0);

  constructor(readonly maxDelayTime: number) {
    super('delay');
  }
}

export class FakeConvolverNode extends FakeAudioNode {
  buffer: unknown = null;
  normalize = true;

  constructor() {
    super('convolver');
  }
}

export class FakeWaveShaperNode extends FakeAudioNode {
  curve: Float32Array | null = null;
  oversample = 'none';

  constructor() {
    super('waveShaper');
  }
}

export class FakeStereoPannerNode extends FakeAudioNode {
  readonly pan = new FakeAudioParam(0);

  constructor() {
    super('stereoPanner');
  }
}

export class FakeDynamicsCompressorNode extends FakeAudioNode {
  readonly threshold = new FakeAudioParam(-24);
  readonly knee = new FakeAudioParam(30);
  readonly ratio = new FakeAudioParam(12);
  readonly attack = new FakeAudioParam(0.003);
  readonly release = new FakeAudioParam(0.25);

  constructor() {
    super('dynamicsCompressor');
  }
}

export class FakeAudioBuffer {
  readonly #channels: Float32Array[];

  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.#channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  get duration(): number {
    return this.length / this.sampleRate;
  }

  getChannelData(channel: number): Float32Array {
    const data = this.#channels[channel];
    if (!data) {
      throw new RangeError(`Channel ${channel} out of range`);
    }
    return data;
  }
}

export class FakeAudioContext {
  currentTime = 0;

  readonly sampleRate: number;
  readonly destination = new FakeAudioNode('destination');

  /** Every node this context has created, for leak and teardown assertions. */
  readonly created: FakeAudioNode[] = [];

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
  }

  /** Moves the audio clock forward, as the hardware would. */
  advance(seconds: number): void {
    this.currentTime += seconds;
  }

  /** Nodes of a given kind, in creation order. */
  nodesOfKind(kind: string): FakeAudioNode[] {
    return this.created.filter((node) => node.kind === kind);
  }

  createGain(): FakeGainNode {
    return this.#track(new FakeGainNode());
  }

  createOscillator(): FakeOscillatorNode {
    return this.#track(new FakeOscillatorNode());
  }

  createBufferSource(): FakeBufferSourceNode {
    return this.#track(new FakeBufferSourceNode());
  }

  createBiquadFilter(): FakeBiquadFilterNode {
    return this.#track(new FakeBiquadFilterNode());
  }

  createDelay(maxDelayTime = 1): FakeDelayNode {
    return this.#track(new FakeDelayNode(maxDelayTime));
  }

  createConvolver(): FakeConvolverNode {
    return this.#track(new FakeConvolverNode());
  }

  createWaveShaper(): FakeWaveShaperNode {
    return this.#track(new FakeWaveShaperNode());
  }

  createStereoPanner(): FakeStereoPannerNode {
    return this.#track(new FakeStereoPannerNode());
  }

  createDynamicsCompressor(): FakeDynamicsCompressorNode {
    return this.#track(new FakeDynamicsCompressorNode());
  }

  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(channels, length, sampleRate);
  }

  #track<TNode extends FakeAudioNode>(node: TNode): TNode {
    this.created.push(node);
    return node;
  }
}

/**
 * Presents a {@link FakeAudioContext} as a `BaseAudioContext`.
 *
 * The cast is confined to this one function. Production code is typed against the
 * real Web Audio interfaces throughout — the substitution exists only at the seam,
 * which is the point of injecting the context rather than constructing it.
 */
export function asAudioContext(fake: FakeAudioContext): BaseAudioContext {
  return fake as unknown as BaseAudioContext;
}

/** Creates a fake context alongside its `BaseAudioContext` view. */
export function createTestContext(sampleRate = 48000): {
  fake: FakeAudioContext;
  context: BaseAudioContext;
} {
  const fake = new FakeAudioContext(sampleRate);
  return { fake, context: asAudioContext(fake) };
}
