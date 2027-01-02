import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PEQFilter } from '../../types/index.ts';
import {
  clearConsolidationCache,
  consolidatePEQ,
  createLayerBFilter,
  createLogGrid,
  EXPORT_HARDWARE_PRESETS,
} from '../../dsp/index.ts';
import { auditSerialized } from '../../dsp/exportAudit.ts';
import { referenceDb } from '../../dsp/reference.ts';
import { BijakLarasAudioEngine } from '../audioEngine.ts';
import { createIirRack } from '../iirRack.ts';
import { inspectImpulse, probeSize } from '../impulse.ts';
import { buildRoutingSnapshot } from '../math.ts';
import { buildWorkletSlotCoeffs, RBJ_EQ_WORKLET_SOURCE } from '../rbjEqWorklet.ts';
import { I18nProvider } from '../../i18n/index.tsx';
import * as native from '../../native/index.ts';
import { AppStoreProvider, useAppStore } from '../../store/appStore.tsx';

vi.mock('../../native/index.ts', async (importOriginal) => ({
  ...await importOriginal<typeof native>(),
  requestNativeAudioFocus: vi.fn(),
  abandonNativeAudioFocus: vi.fn(async () => {}),
  subscribeNativeAudioGuard: vi.fn(() => () => {}),
}));

const RATES = [44100, 48000, 88200, 96000] as const;

interface WorkletInstance {
  port: { onmessage: ((e: { data: unknown }) => void) | null };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

function createWorkletInstance(rate: number, maxSlots: number, initial: PEQFilter[]): WorkletInstance {
  let registered: (new (opts: unknown) => WorkletInstance) | null = null;
  class BaseProcessor {
    port = { onmessage: null as ((e: { data: unknown }) => void) | null };
  }
  const factory = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    'currentTime',
    `${RBJ_EQ_WORKLET_SOURCE}\nreturn true;`,
  );
  factory(
    BaseProcessor,
    (_name: string, cls: new (opts: unknown) => WorkletInstance) => {
      registered = cls;
    },
    rate,
    0,
  );
  if (!registered) throw new Error('Worklet did not register');
  const Proc = registered as new (opts: unknown) => WorkletInstance;
  return new Proc({
    processorOptions: {
      maxSlots,
      initialSlots: buildWorkletSlotCoeffs(initial, rate, maxSlots),
      rampMs: 20,
    },
  });
}

function renderWorkletImpulse(rate: number, tonal: PEQFilter[], local: PEQFilter[], preampDb: number): Float32Array {
  const size = probeSize(rate, [...tonal, ...local]);
  const offset = Math.ceil((rate * 0.05) / 128) * 128;
  const out = new Float32Array(size);
  const amp = 0.125;
  const linearPre = 10 ** (preampDb / 20);
  const rackA = createWorkletInstance(rate, 16, tonal);
  const rackB = createWorkletInstance(rate, 10, local);
  for (let pos = 0; pos < offset + size; pos += 128) {
    const len = Math.min(128, offset + size - pos);
    const inL = new Float32Array(len);
    const inR = new Float32Array(len);
    if (pos === offset) {
      inL[0] = amp * linearPre;
      inR[0] = amp * linearPre;
    }
    const midL = new Float32Array(len);
    const midR = new Float32Array(len);
    const outL = new Float32Array(len);
    const outR = new Float32Array(len);
    rackA.process([[inL, inR]], [[midL, midR]]);
    rackB.process([[midL, midR]], [[outL, outR]]);
    if (pos >= offset) out.set(outL, pos - offset);
  }
  return out;
}

function renderFallbackIirImpulse(rate: number, tonal: PEQFilter[], local: PEQFilter[], preampDb: number): Float32Array {
  const stages: Array<{ ff: number[]; fb: number[] }> = [];
  const makeGain = () => ({
    gain: {
      value: 1,
      setValueAtTime(v: number) { this.value = v; },
      linearRampToValueAtTime(v: number) { this.value = v; },
      cancelScheduledValues() {},
    },
    connect(target: unknown) { return target; },
    disconnect() {},
  });
  const fakeCtx = {
    sampleRate: rate,
    currentTime: 0,
    state: 'running',
    createGain: makeGain,
    createIIRFilter: (ff: number[], fb: number[]) => {
      const stage = { ff: [...ff], fb: [...fb] };
      stages.push(stage);
      return { connect(t: unknown) { return t; }, disconnect() {} };
    },
  } as unknown as BaseAudioContext;
  const rackA = createIirRack(fakeCtx, 16);
  const rackB = createIirRack(fakeCtx, 10);
  rackA.setFilters(tonal, rate);
  rackB.setFilters(local, rate);
  rackA.dispose();
  rackB.dispose();

  const size = probeSize(rate, [...tonal, ...local]);
  const out = new Float32Array(size);
  const amp = 0.125;
  const linearPre = 10 ** (preampDb / 20);
  const states = stages.map(() => ({ x1: 0, x2: 0, y1: 0, y2: 0 }));
  for (let i = 0; i < size; i++) {
    let x = i === 0 ? amp * linearPre : 0;
    for (let s = 0; s < stages.length; s++) {
      const { ff, fb } = stages[s]!;
      const st = states[s]!;
      const y = ff[0]! * x + ff[1]! * st.x1 + ff[2]! * st.x2 - fb[1]! * st.y1 - fb[2]! * st.y2;
      st.x2 = st.x1;
      st.x1 = x;
      st.y2 = st.y1;
      st.y1 = y;
      x = y;
    }
    out[i] = x;
  }
  return out;
}

class FakeAudioParam {
  value: number;
  constructor(initial = 1) { this.value = initial; }
  setValueAtTime(v: number) { this.value = v; return this; }
  linearRampToValueAtTime(v: number) { this.value = v; return this; }
  setTargetAtTime(v: number) { this.value = v; return this; }
  cancelScheduledValues() { return this; }
}

class FakeNode {
  gain = new FakeAudioParam(1);
  threshold = new FakeAudioParam(-0.5);
  knee = new FakeAudioParam(0);
  ratio = new FakeAudioParam(20);
  attack = new FakeAudioParam(0.002);
  release = new FakeAudioParam(0.06);
  reduction = 0;
  curve: Float32Array | null = null;
  oversample = 'none';
  buffer: FakeAudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  onended: (() => void) | null = null;
  connect(target: unknown) { return target; }
  disconnect() {}
  start() {}
  stop() { this.onended?.(); }
}

interface FakeAudioBuffer {
  sampleRate: number;
  duration: number;
  numberOfChannels: number;
  length: number;
  getChannelData(ch: number): Float32Array;
}

function makeFakeBuffer(sampleRate: number, durationSec: number): FakeAudioBuffer {
  const length = Math.round(sampleRate * durationSec);
  const channels = [new Float32Array(length), new Float32Array(length)];
  for (let i = 0; i < length; i++) {
    const v = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    channels[0]![i] = v;
    channels[1]![i] = v;
  }
  return {
    sampleRate,
    duration: durationSec,
    numberOfChannels: 2,
    length,
    getChannelData: (ch: number) => channels[ch]!,
  };
}

interface FakeContextRecord {
  ctx: FakeAudioContext;
  createdBuffers: number[];
  resumeCalls: number;
  closeCalls: number;
  iirFilters: Array<{ ff: number[]; fb: number[] }>;
}

class FakeAudioContext {
  state: 'suspended' | 'running' | 'closed' | 'interrupted' = 'suspended';
  sampleRate: number;
  currentTime = 0;
  destination = new FakeNode();
  audioWorklet: { addModule: (url: string) => Promise<void> } | undefined = undefined;
  record: FakeContextRecord;
  private listeners = new Map<string, Set<() => void>>();

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.record = { ctx: this, createdBuffers: [], resumeCalls: 0, closeCalls: 0, iirFilters: [] };
  }

  addEventListener(name: string, fn: () => void) {
    const set = this.listeners.get(name) ?? new Set();
    set.add(fn);
    this.listeners.set(name, set);
  }
  removeEventListener(name: string, fn: () => void) {
    this.listeners.get(name)?.delete(fn);
  }
  async resume() {
    this.record.resumeCalls++;
    if (this.state === 'closed') throw new Error('closed');
    this.state = 'running';
  }
  async close() {
    this.record.closeCalls++;
    this.state = 'closed';
  }
  createGain() { return new FakeNode(); }
  createDynamicsCompressor() { return new FakeNode(); }
  createWaveShaper() { return new FakeNode(); }
  createBufferSource() { return new FakeNode(); }
  createIIRFilter(ff: number[], fb: number[]) {
    this.record.iirFilters.push({ ff: [...ff], fb: [...fb] });
    return new FakeNode();
  }
  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    this.record.createdBuffers.push(sampleRate);
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      sampleRate,
      length,
      numberOfChannels: channels,
      duration: length / sampleRate,
      getChannelData: (ch: number) => data[ch]!,
    };
  }
  async decodeAudioData() {
    return makeFakeBuffer(48000, 2);
  }
}

function stubAudioGlobals(queue: FakeAudioContext[], mediaPos: { calls: Array<{ duration: number; position: number }> }) {
  const revoked: string[] = [];
  let ctxIdx = 0;
  vi.stubGlobal('URL', {
    createObjectURL: () => `blob:mock-${ctxIdx}`,
    revokeObjectURL: (u: string) => revoked.push(u),
  });
  vi.stubGlobal('window', {
    AudioContext: class {
      constructor() {
        const next = queue[Math.min(ctxIdx++, queue.length - 1)]!;
        return next;
      }
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  vi.stubGlobal('navigator', {
    mediaSession: {
      metadata: null,
      playbackState: 'none',
      setActionHandler() {},
      setPositionState: (s: { duration: number; position: number }) => mediaPos.calls.push(s),
    },
  });
  return { revoked };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('Batch 10.3 — Multi-rate active graph vs preview parity (< 0.01 dB)', () => {
  const freqs = createLogGrid();
  const layer0: PEQFilter[] = [
    { id: 'l0-1', type: 'LSC', enabled: true, fc: 105, gain: -2.5, q: 0.7 },
    { id: 'l0-2', type: 'PK', enabled: true, fc: 2800, gain: 3.0, q: 1.8 },
  ];
  const layerA = { bass: 2.5, vocal: -1.0, treble: 1.5 };
  const layerB = [createLayerBFilter('peak', 6400, 0, { gain: -4.0, q: 8.0 })];

  it.each(RATES)('matches independent referenceDb within 0.01 dB across worklet, fallback, and preview presets at %i Hz', (rate) => {
    const presets = ['standard10', 'protocolMicro8', 'tws5pk'] as const;
    const summary: Record<string, number> = {};

    // Full engine (Branch A actual two-rack split: tonal on rackA, Layer B on rackB)
    clearConsolidationCache();
    const snap = buildRoutingSnapshot({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      auditionMode: 'tuned',
      layerBBypassed: false,
      preview10Band: false,
      sampleRate: rate,
    });
    const branchATonal = snap.branches.layerBBypass.filters;
    const branchAPreamp = snap.branches.fullEngine.preampDb;
    const branchARendered: Partial<Record<'worklet' | 'fallback', ReturnType<typeof inspectImpulse>>> = {};
    for (const path of ['worklet', 'fallback'] as const) {
      const ir = path === 'worklet'
        ? renderWorkletImpulse(rate, branchATonal, layerB, branchAPreamp)
        : renderFallbackIirImpulse(rate, branchATonal, layerB, branchAPreamp);
      const res = inspectImpulse(ir, rate, snap.branches.fullEngine.filters, 0.125, branchAPreamp);
      branchARendered[path] = res;
      summary[`full-${path}`] = res.max;
      expect(res.max).toBeLessThan(0.01);
    }

    for (const presetId of presets) {
      clearConsolidationCache();
      const preview = consolidatePEQ({
        layer0Filters: layer0,
        layerA,
        layerBFilters: layerB,
        freqs,
        mode: 'full',
        sampleRate: rate,
        constraints: EXPORT_HARDWARE_PRESETS[presetId],
      });
      for (const path of ['worklet', 'fallback'] as const) {
        const ir = path === 'worklet'
          ? renderWorkletImpulse(rate, preview.filters, [], preview.preampDb)
          : renderFallbackIirImpulse(rate, preview.filters, [], preview.preampDb);
        const res = inspectImpulse(ir, rate, preview.filters, 0.125, preview.preampDb);
        summary[`${presetId}-${path}`] = res.max;
        expect(res.max).toBeLessThan(0.01);

        // 6 active bands fit inside standard10 (10 slots), so Branch A vs Branch B agrees < 0.01 dB
        if (presetId === 'standard10') {
          const fullRes = branchARendered[path]!;
          const previewAtFullHz = inspectImpulse(ir, rate, snap.branches.fullEngine.filters, 0.125, branchAPreamp);
          expect(previewAtFullHz.max).toBeLessThan(0.01);
          expect(Math.abs(fullRes.max - previewAtFullHz.max)).toBeLessThan(0.01);
        }
      }

      const evalGrid = createLogGrid(20, Math.min(20000, rate * 0.49), 192);
      const expected = referenceDb(preview.filters, evalGrid, rate);
      const audit = auditSerialized(preview, evalGrid, expected, preview.preampDb, rate);
      expect(audit.txt.error.max).toBeLessThan(1e-4);
      expect(audit.poweramp.error.max).toBeLessThan(1e-4);
    }

    // Explicit rejection for probe centre >= Nyquist
    expect(() => probeSize(rate, [{ id: 'nyq', type: 'PK', enabled: true, fc: rate / 2, gain: 3, q: 2 }])).toThrow();
    expect(Math.max(...Object.values(summary))).toBeLessThan(0.01);
  });

  it('captures active preview PEQ and music path cleanly without inferring physical DAC rate', async () => {
    const ctx = new FakeAudioContext(48000);
    const mediaPos = { calls: [] as Array<{ duration: number; position: number }> };
    stubAudioGlobals([ctx], mediaPos);
    const engine = new BijakLarasAudioEngine();
    engine.setEqState({ layer0Filters: layer0, layerA, layerBFilters: layerB, freqs });
    engine.setPreview10Band(true);
    await engine.ensureContext();
    await engine.loadAudioFile(new File([new ArrayBuffer(16)], 'test.wav'));
    await engine.play();

    const peq = engine.captureActivePEQ();
    const path = engine.captureMusicPath();
    expect(peq).not.toBeNull();
    expect(peq!.rate).toBe(48000);
    expect(path).not.toBeNull();
    expect(path!.rate).toBe(48000);
    const status = engine.getStatus();
    expect(status.sampleRate).toBe(48000);
    expect(Object.keys(status).some((k) => /dac/i.test(k))).toBe(false);
    await engine.dispose();
  });
});

describe('Batch 10.3 — Mismatched source/context rates, seek, suspend, interrupted & closed recreation', () => {
  const MISMATCHES = [
    [44100, 48000],
    [44100, 96000],
    [48000, 44100],
    [96000, 44100],
    [96000, 48000],
    [48000, 88200],
  ] as const;

  it.each(MISMATCHES)('keeps metadata/loop on sourceRate=%i Hz and EQ/status on contextRate=%i Hz', async (sourceRate, contextRate) => {
    const ctx = new FakeAudioContext(contextRate);
    ctx.decodeAudioData = async () => makeFakeBuffer(sourceRate, 3);
    const mediaPos = { calls: [] as Array<{ duration: number; position: number }> };
    stubAudioGlobals([ctx], mediaPos);

    const engine = new BijakLarasAudioEngine();
    engine.setEqState({
      layer0Filters: [{ id: 'l0', type: 'PK', enabled: true, fc: 1000, gain: 3, q: 1.5 }],
      layerA: { bass: 1, vocal: 0, treble: -1 },
      layerBFilters: [],
      freqs: createLogGrid(),
    });
    const meta = await engine.loadAudioFile(new File([new ArrayBuffer(16)], 'mix.wav'));
    expect(meta?.sampleRate).toBe(sourceRate);
    expect(engine.getStatus().sampleRate).toBe(contextRate);

    engine.setLoopWindow(0.5, 2.0);
    await engine.play();
    expect(ctx.record.createdBuffers.at(-1)).toBe(sourceRate);
    expect(engine.getActiveSpectrumWeights()).not.toBeNull();
    expect(ctx.record.iirFilters.length).toBeGreaterThan(0);
    await engine.dispose();
  });

  it('clamps seek, ignores non-finite seeks, updates MediaSession, and preserves offset on suspend/interrupted/closed recreation', async () => {
    const ctx1 = new FakeAudioContext(48000);
    const ctx2 = new FakeAudioContext(96000);
    ctx1.decodeAudioData = async () => makeFakeBuffer(48000, 10);
    ctx1.audioWorklet = { addModule: async () => {} };
    ctx2.audioWorklet = { addModule: async () => {} };
    const mediaPos = { calls: [] as Array<{ duration: number; position: number }> };
    const { revoked } = stubAudioGlobals([ctx1, ctx2], mediaPos);
    vi.stubGlobal('AudioWorkletNode', class extends FakeNode {
      port = { postMessage() {}, close() {} };
    });

    const engine = new BijakLarasAudioEngine();
    engine.setPreview10Band(true);
    engine.setEqState({
      layer0Filters: [{ id: 'l0', type: 'PK', enabled: true, fc: 1000, gain: 2, q: 1.0 }],
      layerA: { bass: 2, vocal: 0, treble: 0 },
      layerBFilters: [],
      freqs: createLogGrid(),
    });
    await engine.loadAudioFile(new File([new ArrayBuffer(16)], 'track.wav'));
    await engine.play();

    // Seek while playing + clamp + NaN guard
    engine.seek(3.2);
    expect(engine.getCurrentTimeSec()).toBeCloseTo(3.2, 2);
    engine.seek(999);
    expect(engine.getCurrentTimeSec()).toBeCloseTo(9.999, 2);
    engine.seek(-5);
    expect(engine.getCurrentTimeSec()).toBeCloseTo(0, 2);
    engine.seek(Number.NaN);
    expect(engine.getCurrentTimeSec()).toBeCloseTo(0, 2);
    engine.seek(4.5);
    expect(mediaPos.calls.at(-1)?.position).toBeCloseTo(4.5, 2);

    // Suspended resume preserves offset
    engine.pause();
    expect(engine.getCurrentTimeSec()).toBeCloseTo(4.5, 2);
    ctx1.state = 'suspended';
    await engine.play();
    expect(ctx1.state).toBe('running');
    expect(engine.getCurrentTimeSec()).toBeCloseTo(4.5, 2);

    // Interrupted resume preserves offset
    ctx1.state = 'interrupted';
    await engine.ensureContext();
    expect(ctx1.state).toBe('running');

    // Closed context triggers full teardown & recreation at 96 kHz
    const beforeCount = engine.getConsolidationComputeCount();
    ctx1.state = 'closed';
    await engine.play();
    expect(engine.getStatus().sampleRate).toBe(96000);
    expect(engine.getCurrentTimeSec()).toBeCloseTo(4.5, 2);
    expect(revoked.length).toBeGreaterThanOrEqual(1);
    expect(engine.getConsolidationComputeCount()).toBeGreaterThan(beforeCount);

    await engine.dispose();
  });

  it('cleans up partial state if initializeGraph throws so a subsequent call retries cleanly', async () => {
    let calls = 0;
    const goodCtx = new FakeAudioContext(48000);
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:ok', revokeObjectURL: () => {} });
    vi.stubGlobal('window', {
      AudioContext: class {
        constructor() {
          calls++;
          if (calls === 1) {
            return {
              state: 'suspended',
              sampleRate: 48000,
              addEventListener() {},
              createGain() { throw new Error('boom'); },
            };
          }
          return goodCtx;
        }
      },
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    });
    const engine = new BijakLarasAudioEngine();
    await expect(engine.ensureContext()).rejects.toThrow('boom');
    const ctx = await engine.ensureContext();
    expect(ctx).toBe(goodCtx);
    expect(calls).toBe(2);
    await engine.dispose();
  });
});

describe('Batch 10.3 — Store-level explicit recovery after route/focus interruptions', () => {
  it.each(['unplug-speaker', 'permanent-loss', 'transient-loss', 'unknown-route'] as const)(
    'requires exactly one explicit Play tap to recover after %s',
    async (scenario) => {
      const doc = { nodeType: 9, addEventListener() {} };
      const container = {
        nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
        ownerDocument: doc, addEventListener() {},
      };
      vi.stubGlobal('window', { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout, setInterval, clearInterval });
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      let store!: ReturnType<typeof useAppStore>;
      function Probe() { store = useAppStore(); return null; }
      const root = createRoot(container as unknown as HTMLElement);
      try {
        await act(() => root.render(createElement(I18nProvider, {
          children: createElement(AppStoreProvider, { children: createElement(Probe) }),
        })));
        await vi.waitFor(async () => {
          await act(async () => {});
          expect(store.state.isHydrated).toBe(true);
        });
        vi.spyOn(BijakLarasAudioEngine.prototype, 'loadAudioFile').mockImplementation(async (file) => ({
          name: file.name, durationSec: 2, sampleRate: 48000, trimDb: 0, peakDb: -6,
        }));
        const play = vi.spyOn(BijakLarasAudioEngine.prototype, 'play').mockResolvedValue();
        vi.mocked(native.requestNativeAudioFocus).mockResolvedValue(true);

        await act(() => store.loadAudioFile(new File([], 'recover.wav')));
        await act(() => store.togglePlayPause());
        expect(play).toHaveBeenCalledTimes(1);

        const guard = vi.mocked(native.subscribeNativeAudioGuard).mock.calls[0]![0];
        await act(() => {
          if (scenario === 'unplug-speaker') {
            guard.onRouteChanged?.({ route: 'speaker', label: 'Speaker', isSpeaker: true, isBluetooth: false });
            guard.onBecomingNoisy?.();
          } else if (scenario === 'permanent-loss') {
            guard.onAudioFocusLost?.({ requestId: 1, focusChange: -1, permanent: true });
          } else if (scenario === 'transient-loss') {
            guard.onAudioFocusLost?.({ requestId: 1, focusChange: -2, permanent: false });
          } else {
            guard.onRouteChanged?.({ route: 'unknown', label: 'Unknown', isSpeaker: false, isBluetooth: false });
            guard.onBecomingNoisy?.();
          }
        });
        expect(store.state.isPlaying).toBe(false);
        expect(play).toHaveBeenCalledTimes(1);

        await act(() => store.togglePlayPause());
        expect(play).toHaveBeenCalledTimes(2);
      } finally {
        await act(() => root.unmount());
      }
    },
  );
});
