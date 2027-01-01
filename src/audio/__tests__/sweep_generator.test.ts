import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BijakLarasAudioEngine } from '../audioEngine.ts';
import { BijakLarasSweepGenerator } from '../sweepGenerator.ts';
import {
  buildPeriodicThirdOctPinkWavetable,
  computePeakDb,
  computeRmsDb,
  DEFAULT_SWEEP_BASE_DBFS,
  DEFAULT_SWEEP_MAX_PEAK_DBFS,
  PINK_WAVETABLE_SHOULDER_LIMIT,
  PINK_WAVETABLE_STRIDE,
  pinkNoiseNyquistKnee,
  pinkNoisePlaybackRate,
} from '../sweepMath.ts';
import { fftRadix2 } from '../smartLoopMath.ts';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface MockAudioParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  cancelScheduledValues: ReturnType<typeof vi.fn>;
}

function createMockAudioParam(initial = 0): MockAudioParam {
  const param: MockAudioParam = {
    value: initial,
    setValueAtTime: vi.fn((v: number) => {
      param.value = v;
      return param;
    }),
    linearRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
      return param;
    }),
    setTargetAtTime: vi.fn((v: number) => {
      param.value = v;
      return param;
    }),
    cancelScheduledValues: vi.fn(() => param),
  };
  return param;
}

interface MockOscillatorRecord {
  type: OscillatorType;
  frequency: MockAudioParam;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface MockGainRecord {
  gain: MockAudioParam;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockPannerRecord {
  pan: MockAudioParam;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

function createMockWebAudioEnv(sampleRate = 48000) {
  const oscillators: MockOscillatorRecord[] = [];
  const gains: MockGainRecord[] = [];
  const panners: MockPannerRecord[] = [];
  const merger = { connect: vi.fn(), disconnect: vi.fn() };
  const bufferSources: Array<{
    buffer: AudioBuffer | null;
    loop: boolean;
    playbackRate: MockAudioParam;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  }> = [];

  const createBuffer = vi.fn((channels: number, length: number, sr: number) => {
    const channelData = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate: sr,
      duration: length / sr,
      getChannelData: (ch: number) => channelData[ch]!,
      copyFromChannel: () => {},
      copyToChannel: () => {},
    } as unknown as AudioBuffer;
  });

  const ctx = {
    sampleRate,
    currentTime: 1.0,
    state: 'running',
    createOscillator: vi.fn(() => {
      const osc: MockOscillatorRecord = {
        type: 'sine',
        frequency: createMockAudioParam(440),
        start: vi.fn(),
        stop: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        onended: null,
      };
      oscillators.push(osc);
      return osc as unknown as OscillatorNode;
    }),
    createGain: vi.fn(() => {
      const gain: MockGainRecord = {
        gain: createMockAudioParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(gain);
      return gain as unknown as GainNode;
    }),
    createStereoPanner: vi.fn(() => {
      const panner: MockPannerRecord = {
        pan: createMockAudioParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      panners.push(panner);
      return panner as unknown as StereoPannerNode;
    }),
    createChannelMerger: vi.fn(() => merger),
    createBuffer,
    createBufferSource: vi.fn(() => {
      const src = {
        buffer: null as AudioBuffer | null,
        loop: false,
        playbackRate: createMockAudioParam(1),
        start: vi.fn(),
        stop: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        onended: null as (() => void) | null,
      };
      bufferSources.push(src);
      return src as unknown as AudioBufferSourceNode;
    }),
  } as unknown as AudioContext;

  const sweepInputNode = {
    gain: createMockAudioParam(1),
    connect: vi.fn(),
    disconnect: vi.fn(),
  } as unknown as GainNode;

  const setSweepGateOpen = vi.fn();

  return {
    ctx,
    sweepInputNode,
    setSweepGateOpen,
    oscillators,
    gains,
    panners,
    merger,
    bufferSources,
    createBuffer,
  };
}

describe('Phase 2 SweepGenerator: Race Conditions, Continuous Sine/Warble & Safety', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('closes Start -> Stop race condition while ensureContext() is pending (0 active sources after Stop)', async () => {
    const env = createMockWebAudioEnv(48000);
    const pendingCtx = createDeferred<AudioContext>();

    const mockEngine = {
      ensureContext: vi.fn(() => pendingCtx.promise),
      getSweepInputNode: vi.fn(() => env.sweepInputNode),
      setSweepGateOpen: env.setSweepGateOpen,
    } as unknown as BijakLarasAudioEngine;

    const gen = new BijakLarasSweepGenerator(mockEngine);
    expect(gen.getState().toneMode).toBe('sine'); // Pure Sine is default

    const startPromise = gen.start(7800, 'sine');
    // User taps Stop BEFORE ensureContext() resolves
    gen.stop();

    // Now ensureContext() resolves late
    pendingCtx.resolve(env.ctx);
    await startPromise;

    expect(gen.getState().isPlaying).toBe(false);
    expect(gen.getActiveSourceCount()).toBe(0);
    expect(env.oscillators).toHaveLength(0);
    expect(env.bufferSources).toHaveLength(0);

    gen.dispose();
  });

  it('closes Refresh / tone-mode switch -> Stop race condition (0 active sources after Stop)', async () => {
    const env = createMockWebAudioEnv(48000);
    const secondEnsure = createDeferred<AudioContext>();
    let callCount = 0;

    const mockEngine = {
      ensureContext: vi.fn(() => {
        callCount++;
        return callCount === 1 ? Promise.resolve(env.ctx) : secondEnsure.promise;
      }),
      getSweepInputNode: vi.fn(() => env.sweepInputNode),
      setSweepGateOpen: env.setSweepGateOpen,
    } as unknown as BijakLarasAudioEngine;

    const gen = new BijakLarasSweepGenerator(mockEngine);
    await gen.start(7800, 'sine');
    expect(gen.getActiveSourceCount()).toBe(1);
    expect(env.oscillators).toHaveLength(1);

    // Switch tone mode (triggers async refreshActiveTone awaiting secondEnsure)
    gen.setToneMode('warble');
    // Immediately Stop before secondEnsure resolves
    gen.stop();

    expect(gen.getActiveSourceCount()).toBe(0);
    expect(env.oscillators[0]!.stop).toHaveBeenCalledTimes(1);

    // Late resolution of refreshActiveTone MUST NOT spawn Warble oscillators
    secondEnsure.resolve(env.ctx);
    await Promise.resolve();
    await Promise.resolve();

    expect(gen.getState().isPlaying).toBe(false);
    expect(gen.getActiveSourceCount()).toBe(0);
    expect(env.oscillators).toHaveLength(1); // No new Warble oscillators spawned
    expect(env.bufferSources).toHaveLength(0);

    gen.dispose();
  });

  it('executes 60 consecutive frequency updates on Pure Sine and Warble with 0 buffer regenerations and continuous setTargetAtTime', async () => {
    const env = createMockWebAudioEnv(48000);
    const mockEngine = {
      ensureContext: vi.fn(async () => env.ctx),
      getSweepInputNode: vi.fn(() => env.sweepInputNode),
      setSweepGateOpen: env.setSweepGateOpen,
    } as unknown as BijakLarasAudioEngine;

    const gen = new BijakLarasSweepGenerator(mockEngine);

    // 1) Pure Sine: 60 consecutive frequency drags
    await gen.start(4000, 'sine');
    expect(gen.getActiveSourceCount()).toBe(1);
    const sineOsc = env.oscillators[0]!;

    for (let i = 1; i <= 60; i++) {
      gen.setFrequency(4000 + i * 120);
    }

    expect(env.createBuffer).toHaveBeenCalledTimes(0);
    expect(env.bufferSources).toHaveLength(0);
    expect(env.oscillators).toHaveLength(1); // Reused continuous oscillator!
    expect(sineOsc.frequency.cancelScheduledValues).toHaveBeenCalledTimes(60);
    expect(sineOsc.frequency.setTargetAtTime).toHaveBeenCalledTimes(60);
    expect(sineOsc.frequency.value).toBe(4000 + 60 * 120);

    // 2) Warble (±6%, 6 Hz FM): switch mode & perform 60 consecutive frequency drags
    gen.setToneMode('warble');
    await Promise.resolve();
    await Promise.resolve();

    expect(gen.getActiveSourceCount()).toBe(2); // mainOsc + LFO osc
    const warbleMainOsc = env.oscillators[1]!;
    const warbleLfoOsc = env.oscillators[2]!;
    expect(warbleLfoOsc.frequency.value).toBe(6);

    // Find the LFO depth GainNode (initialized to 0.06 * fc)
    const initialWarbleFc = 4000 + 60 * 120;
    const depthGain = env.gains.find(
      (g) => Math.abs(g.gain.value - initialWarbleFc * 0.06) < 1e-3,
    );
    expect(depthGain).toBeDefined();

    for (let i = 1; i <= 60; i++) {
      gen.setFrequency(5000 + i * 100);
    }

    expect(env.createBuffer).toHaveBeenCalledTimes(0);
    expect(env.bufferSources).toHaveLength(0);
    expect(warbleMainOsc.frequency.cancelScheduledValues).toHaveBeenCalledTimes(60);
    expect(warbleMainOsc.frequency.setTargetAtTime).toHaveBeenCalledTimes(60);
    expect(depthGain!.gain.cancelScheduledValues).toHaveBeenCalledTimes(60);
    expect(depthGain!.gain.setTargetAtTime).toHaveBeenCalledTimes(60);
    expect(depthGain!.gain.value).toBeCloseTo((5000 + 60 * 100) * 0.06, 4);

    gen.stop();
    expect(gen.getActiveSourceCount()).toBe(0);
    gen.dispose();
  });

  it.each(['sine', 'warble', 'thirdOctNoise'] as const)(
    'preserves Both per-channel level when routing %s to either side', async (tone) => {
      const env = createMockWebAudioEnv();
      const gen = new BijakLarasSweepGenerator({
        ensureContext: async () => env.ctx,
        getSweepInputNode: () => env.sweepInputNode,
        setSweepGateOpen: env.setSweepGateOpen,
      } as unknown as BijakLarasAudioEngine);
      await gen.start(1000, tone);
      try {
        const source = env.bufferSources[0] ?? env.oscillators[0]!;
        const channels = env.bufferSources[0]?.buffer?.numberOfChannels ?? 1;
        const read = () => {
          const output = [0, 0];
          // Evaluate a unit frame through the actual connections at settled gain values.
          const visit = (node: unknown, frame: number[], input = 0) => {
            if (node === env.sweepInputNode) {
              output[0]! += frame[0]!;
              output[1]! += frame[1] ?? frame[0]!;
              return;
            }
            const gain = env.gains.find((g) => g === node);
            const panner = env.panners.find((p) => p === node);
            const connected = gain ?? panner ?? (node === env.merger ? env.merger : source);
            expect(connected).toBe(node);
            if (gain) frame = frame.map((x) => x * gain.gain.value);
            if (panner) {
              const l = frame[0]!;
              const r = frame[1];
              const pan = panner.pan.value;
              // Equal-power Web Audio panning at center and the two endpoints.
              frame = pan === 0
                ? r === undefined ? [l * Math.SQRT1_2, l * Math.SQRT1_2] : frame
                : pan < 0 ? [l + (r ?? 0), 0] : [0, l + (r ?? 0)];
            }
            if (node === env.merger) {
              expect(frame).toHaveLength(1);
              frame = input === 0 ? [frame[0]!, 0] : [0, frame[0]!];
            }
            for (const [target, , targetInput] of connected.connect.mock.calls) visit(target, frame, targetInput);
          };
          visit(source, Array<number>(channels).fill(1));
          return output;
        };
        const baseline = tone === 'thirdOctNoise' ? 1 : 10 ** (DEFAULT_SWEEP_BASE_DBFS / 20);
        for (const mode of ['stereo', 'left', 'right', 'stereo'] as const) {
          gen.setChannelMode(mode);
          const [left, right] = read();
          expect.soft(left, `${mode} left`).toBeCloseTo(mode === 'right' ? 0 : baseline, 10);
          expect.soft(right, `${mode} right`).toBeCloseTo(mode === 'left' ? 0 : baseline, 10);
        }
      } finally {
        gen.dispose();
      }
    },
  );

  it('supports Banding Jiran A -> B -> C crisp alternation', async () => {
    vi.useFakeTimers();
    const env = createMockWebAudioEnv(48000);
    const mockEngine = {
      ensureContext: vi.fn(async () => env.ctx),
      getSweepInputNode: vi.fn(() => env.sweepInputNode),
      setSweepGateOpen: env.setSweepGateOpen,
    } as unknown as BijakLarasAudioEngine;

    const gen = new BijakLarasSweepGenerator(mockEngine);
    gen.setNeighborBounds(7000, 8600);
    await gen.start(7800, 'sine');


    // Banding Jiran A -> B -> C cycle (700 ms tone, 50 ms gap)
    gen.setNeighborActive(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(gen.getState().neighborPhase).toBe('A');
    expect(gen.getState().activeHz).toBe(Math.round(7000 * 0.95));

    vi.advanceTimersByTime(700);
    expect(gen.getState().neighborPhase).toBe('gap');

    vi.advanceTimersByTime(50);
    expect(gen.getState().neighborPhase).toBe('B');
    expect(gen.getState().activeHz).toBe(7800);

    vi.advanceTimersByTime(700);
    expect(gen.getState().neighborPhase).toBe('gap');

    vi.advanceTimersByTime(50);
    expect(gen.getState().neighborPhase).toBe('C');
    expect(gen.getState().activeHz).toBe(Math.round(8600 * 1.05));

    // Zero buffer regenerations throughout Pure Sine A/B/C alternation
    expect(env.createBuffer).toHaveBeenCalledTimes(0);

    gen.stop();
    expect(gen.getActiveSourceCount()).toBe(0);
    gen.dispose();
  });

  it('auto-stops active test tone on visibilitychange (document.hidden) and pagehide', async () => {
    const env = createMockWebAudioEnv(48000);
    const mockEngine = {
      ensureContext: vi.fn(async () => env.ctx),
      getSweepInputNode: vi.fn(() => env.sweepInputNode),
      setSweepGateOpen: env.setSweepGateOpen,
    } as unknown as BijakLarasAudioEngine;

    const docListeners = new Map<string, Set<EventListener>>();
    const winListeners = new Map<string, Set<EventListener>>();
    let isHidden = false;

    const fakeDoc = {
      get hidden() {
        return isHidden;
      },
      addEventListener: (ev: string, fn: EventListener) => {
        if (!docListeners.has(ev)) docListeners.set(ev, new Set());
        docListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: EventListener) => {
        docListeners.get(ev)?.delete(fn);
      },
    };

    const fakeWin = {
      addEventListener: (ev: string, fn: EventListener) => {
        if (!winListeners.has(ev)) winListeners.set(ev, new Set());
        winListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: EventListener) => {
        winListeners.get(ev)?.delete(fn);
      },
    };

    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', fakeWin);

    try {
      const gen = new BijakLarasSweepGenerator(mockEngine);
      await gen.start(7800, 'sine');
      expect(gen.getState().isPlaying).toBe(true);
      expect(gen.getActiveSourceCount()).toBe(1);

      // Simulate tab hidden
      isHidden = true;
      for (const fn of docListeners.get('visibilitychange') ?? []) {
        fn(new Event('visibilitychange'));
      }
      expect(gen.getState().isPlaying).toBe(false);
      expect(gen.getActiveSourceCount()).toBe(0);

      // Restart and simulate pagehide
      isHidden = false;
      await gen.start(7800, 'warble');
      expect(gen.getState().isPlaying).toBe(true);
      expect(gen.getActiveSourceCount()).toBe(2);

      for (const fn of winListeners.get('pagehide') ?? []) {
        fn(new Event('pagehide'));
      }
      expect(gen.getState().isPlaying).toBe(false);
      expect(gen.getActiveSourceCount()).toBe(0);

      gen.dispose();
      expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
      expect(winListeners.get('pagehide')?.size ?? 0).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('periodic 1/3-octave pink wavetable is calibrated to -28 dBFS RMS, strictly band-limited, and Nyquist-safe', () => {
    const table = buildPeriodicThirdOctPinkWavetable();
    const rmsDb = computeRmsDb(table);
    const peakDb = computePeakDb(table);

    expect(Math.abs(rmsDb - DEFAULT_SWEEP_BASE_DBFS)).toBeLessThan(0.2);
    expect(peakDb).toBeLessThanOrEqual(DEFAULT_SWEEP_MAX_PEAK_DBFS + 1e-6);

    // Verify band-limiting via FFT on a 16384-sample window: nominal carrier is at bin N / stride = 1024
    const fftSize = 16384;
    const re = new Float64Array(fftSize);
    const im = new Float64Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
      re[i] = table[i]! * hann;
    }
    fftRadix2(re, im);

    const nominalBin = fftSize / PINK_WAVETABLE_STRIDE; // 1024
    let inBandPower = 0;
    let outOfBandPower = 0;
    for (let k = 1; k < fftSize / 2; k++) {
      const p = re[k]! * re[k]! + im[k]! * im[k]!;
      const octDist = Math.abs(Math.log2(k / nominalBin));
      if (octDist <= 0.28) {
        inBandPower += p;
      } else if (octDist >= 0.4) {
        outOfBandPower += p;
      }
    }
    // Over 99.9% of spectral energy sits inside the 1/3-octave passband + cosine shoulders (> 30 dB rejection)
    expect(10 * Math.log10(inBandPower / Math.max(outOfBandPower, 1e-30))).toBeGreaterThan(30);

    // Nyquist knee anti-aliasing check on 44.1 kHz and 32 kHz (Bluetooth HFP) sample rates
    for (const sr of [44100, 48000, 32000]) {
      const rate16k = pinkNoisePlaybackRate(16000, sr);
      const effectiveCenterHz = (rate16k * sr) / PINK_WAVETABLE_STRIDE;
      const upperShoulderHz = effectiveCenterHz * PINK_WAVETABLE_SHOULDER_LIMIT;
      expect(upperShoulderHz).toBeLessThan(sr * 0.5);
      expect(pinkNoiseNyquistKnee(sr)).toBeCloseTo((sr * 0.5) / PINK_WAVETABLE_SHOULDER_LIMIT, 4);
    }
  });

  it('glides 1/3 Oct Pink Noise smoothly over 60 scrubs and A/B/C alternation with only 1 cached buffer creation', async () => {
    vi.useFakeTimers();
    const env = createMockWebAudioEnv(44100);
    const mockEngine = {
      ensureContext: vi.fn(async () => env.ctx),
      getSweepInputNode: vi.fn(() => env.sweepInputNode),
      setSweepGateOpen: env.setSweepGateOpen,
    } as unknown as BijakLarasAudioEngine;

    const gen = new BijakLarasSweepGenerator(mockEngine);
    await gen.start(4000, 'thirdOctNoise');

    expect(gen.getActiveSourceCount()).toBe(1);
    expect(env.createBuffer).toHaveBeenCalledTimes(1);
    expect(env.bufferSources).toHaveLength(1);
    const noiseSrc = env.bufferSources[0]!;
    expect(noiseSrc.loop).toBe(true);
    expect(noiseSrc.playbackRate.value).toBeCloseTo(pinkNoisePlaybackRate(4000, 44100), 6);

    // 60 consecutive frequency drags -> 0 extra buffer rebuilds, 60 smooth playbackRate glides
    for (let i = 1; i <= 60; i++) {
      gen.setFrequency(4000 + i * 200);
    }
    expect(env.createBuffer).toHaveBeenCalledTimes(1);
    expect(env.bufferSources).toHaveLength(1);
    expect(noiseSrc.playbackRate.setTargetAtTime).toHaveBeenCalledTimes(60);
    expect(noiseSrc.playbackRate.value).toBeCloseTo(pinkNoisePlaybackRate(16000, 44100), 6);

    // Banding Jiran A -> B -> C reuses the same cached AudioBuffer and continuous BufferSource
    gen.setNeighborBounds(7000, 8600);
    gen.setFrequency(7800);
    gen.setNeighborActive(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(env.createBuffer).toHaveBeenCalledTimes(1);
    expect(gen.getState().neighborPhase).toBe('A');
    vi.advanceTimersByTime(750);
    expect(gen.getState().neighborPhase).toBe('B');
    vi.advanceTimersByTime(750);
    expect(gen.getState().neighborPhase).toBe('C');
    expect(env.createBuffer).toHaveBeenCalledTimes(1);

    gen.stop();
    expect(gen.getActiveSourceCount()).toBe(0);
    gen.dispose();
  });
});
