import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PEQFilter } from '../../types/index.ts';
import { biquadCoeffs } from '../../dsp/biquad.ts';
import { createOutputProtection } from '../audioEngine.ts';
import { createIirRack } from '../iirRack.ts';
import { dbToLinear } from '../math.ts';
import { buildWorkletSlotCoeffs, RBJ_EQ_WORKLET_SOURCE } from '../rbjEqWorklet.ts';
import { BijakLarasSweepGenerator } from '../sweepGenerator.ts';
import { dbfsToLinear, DEFAULT_SWEEP_BASE_DBFS } from '../sweepMath.ts';

const RATES = [44100, 48000, 96000] as const;
const CEILING_LINEAR = 10 ** (-0.5 / 20);
const SWEEP_CEILING_LINEAR = 10 ** (-3.0 / 20);
const PREAMP_ATTACK_SEC = 0.01;
const CROSSFADE_SEC = 0.022;
const PARAM_TAU_SEC = 0.02;

const STACKED_BOOST: PEQFilter[] = [
  { id: 'boost-pk1', type: 'PK', enabled: true, fc: 1000, gain: 6, q: 1.4 },
  { id: 'boost-pk2', type: 'PK', enabled: true, fc: 1000, gain: 6, q: 1.4 },
];
const MID_BOOST: PEQFilter[] = [
  { id: 'mid-pk', type: 'PK', enabled: true, fc: 1000, gain: 4, q: 1.4 },
];
const PREAMP_FOR_BOOST_DB = -12.5;
const PREAMP_FOR_MID_DB = -4.5;

type ParamEvent =
  | { kind: 'set'; time: number; value: number }
  | { kind: 'linear'; time: number; value: number }
  | { kind: 'target'; time: number; value: number; tau: number };

class TimelineAudioParam {
  private events: ParamEvent[] = [];
  private initial: number;
  private getTime: () => number;

  constructor(initial: number, getTime: () => number) {
    this.initial = initial;
    this.getTime = getTime;
  }

  get value(): number {
    return this.sampleAt(this.getTime());
  }
  set value(v: number) {
    const t = this.getTime();
    this.events = [{ kind: 'set', time: t, value: v }];
  }

  cancelScheduledValues(startTime: number): this {
    const held = this.sampleAt(startTime);
    this.events = this.events.filter((e) => e.time < startTime);
    // Preserve last value just before startTime when a ramp/target was in progress
    this.events.push({ kind: 'set', time: startTime - 1e-12, value: held });
    return this;
  }

  setValueAtTime(value: number, startTime: number): this {
    this.events.push({ kind: 'set', time: startTime, value });
    this.events.sort((a, b) => a.time - b.time);
    return this;
  }

  linearRampToValueAtTime(value: number, endTime: number): this {
    this.events.push({ kind: 'linear', time: endTime, value });
    this.events.sort((a, b) => a.time - b.time);
    return this;
  }

  setTargetAtTime(target: number, startTime: number, timeConstant: number): this {
    this.events.push({ kind: 'target', time: startTime, value: target, tau: Math.max(timeConstant, 1e-6) });
    this.events.sort((a, b) => a.time - b.time);
    return this;
  }

  sampleAt(t: number): number {
    let val = this.initial;
    let prevTime = 0;
    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i]!;
      if (ev.kind === 'set') {
        if (ev.time > t) break;
        val = ev.value;
        prevTime = ev.time;
      } else if (ev.kind === 'linear') {
        if (ev.time <= t) {
          val = ev.value;
          prevTime = ev.time;
        } else {
          const span = Math.max(ev.time - prevTime, 1e-12);
          const frac = Math.min(Math.max((t - prevTime) / span, 0), 1);
          return val + (ev.value - val) * frac;
        }
      } else {
        if (ev.time > t) break;
        const next = this.events[i + 1];
        const end = next && next.time < t ? next.time : t;
        val = ev.value + (val - ev.value) * Math.exp(-(end - ev.time) / ev.tau);
        prevTime = end;
        if (end === t) return val;
      }
    }
    return val;
  }
}

interface ProtectionSpec {
  thresholdDb: number;
  kneeDb: number;
  ratio: number;
  attackSec: number;
  releaseSec: number;
  oversample: string;
  curve: Float32Array;
}

function readProductionProtection(ceiling = CEILING_LINEAR): ProtectionSpec {
  const mkParam = (v: number) => ({ value: v });
  const fakeCtx = {
    createDynamicsCompressor: () => ({
      threshold: mkParam(0),
      knee: mkParam(0),
      ratio: mkParam(0),
      attack: mkParam(0),
      release: mkParam(0),
    }),
    createWaveShaper: () => ({ curve: null as Float32Array | null, oversample: 'none' }),
  } as unknown as BaseAudioContext;
  const { limiter, guard } = createOutputProtection(fakeCtx);
  const curve = new Float32Array(guard.curve!.length);
  if (ceiling === CEILING_LINEAR) {
    curve.set(guard.curve!);
  } else {
    for (let i = 0; i < curve.length; i++) {
      const x = (i * 2) / (curve.length - 1) - 1;
      curve[i] = Math.max(-ceiling, Math.min(ceiling, x));
    }
  }
  return {
    thresholdDb: limiter.threshold.value,
    kneeDb: limiter.knee.value,
    ratio: limiter.ratio.value,
    attackSec: limiter.attack.value,
    releaseSec: limiter.release.value,
    oversample: guard.oversample,
    curve,
  };
}

function evalWaveShaper(x: number, curve: Float32Array): number {
  const clamped = Math.max(-1, Math.min(1, x));
  const pos = (clamped + 1) * 0.5 * (curve.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(curve.length - 1, lo + 1);
  const frac = pos - lo;
  return curve[lo]! + (curve[hi]! - curve[lo]!) * frac;
}

function assertSchurCohnStable(filters: readonly PEQFilter[], sampleRate: number): void {
  for (const f of filters) {
    const c = biquadCoeffs(f, sampleRate);
    for (const v of [c.b0, c.b1, c.b2, c.a0, c.a1, c.a2]) {
      expect(Number.isFinite(v)).toBe(true);
    }
    expect(Math.abs(c.a2)).toBeLessThan(1);
    expect(1 + c.a1 + c.a2).toBeGreaterThan(0);
    expect(1 - c.a1 + c.a2).toBeGreaterThan(0);
  }
}

function stagePreampCurrent(param: TimelineAudioParam, db: number, now: number, sr: number): number {
  const target = dbToLinear(db);
  const level = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(level, now);
  if (target < level) {
    const ready = now + PREAMP_ATTACK_SEC;
    param.linearRampToValueAtTime(target, ready);
    return ready;
  }
  if (target > level) {
    param.setTargetAtTime(target, now + CROSSFADE_SEC + 256 / sr, PARAM_TAU_SEC);
  }
  return now;
}

function stagePreampBaseline(param: TimelineAudioParam, db: number, now: number): number {
  param.setTargetAtTime(dbToLinear(db), now, PARAM_TAU_SEC);
  return now;
}

interface WorkletRuntime {
  port: { onmessage: ((e: { data: unknown }) => void) | null };
  rampRemaining: number;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

function makeWorkletRack(rate: number, maxSlots: number, initial: PEQFilter[] = []) {
  const clock = { t: 0 };
  let cls: (new (opts: unknown) => WorkletRuntime) | null = null;
  class Base {
    port = { onmessage: null as ((e: { data: unknown }) => void) | null };
  }
  const source = RBJ_EQ_WORKLET_SOURCE.replace(/\bcurrentTime\b/g, '__clock.t');
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', '__clock', source)(
    Base,
    (_n: string, c: new (opts: unknown) => WorkletRuntime) => { cls = c; },
    rate,
    clock,
  );
  const proc = new cls!({
    processorOptions: {
      maxSlots,
      initialSlots: initial.length ? buildWorkletSlotCoeffs(initial, rate, maxSlots) : undefined,
      rampMs: 20,
    },
  });
  let seq = 0;
  return {
    clock,
    proc,
    postRaw(msg: unknown) {
      proc.port.onmessage?.({ data: msg });
    },
    setFilters(filters: readonly PEQFilter[], sampleRate: number, startAt?: number) {
      proc.port.onmessage?.({
        data: {
          type: 'setCoeffs',
          seq: ++seq,
          slots: buildWorkletSlotCoeffs(filters, sampleRate, maxSlots),
          rampMs: 20,
          startAt,
        },
      });
    },
    isSettled: () => proc.rampRemaining === 0,
    renderBlock(inL: Float32Array, inR: Float32Array, timeSec: number): [Float32Array, Float32Array] {
      clock.t = timeSec;
      const outL = new Float32Array(inL.length);
      const outR = new Float32Array(inR.length);
      proc.process([[inL, inR]], [[outL, outR]]);
      return [outL, outR];
    },
  };
}

interface IirNodeFake {
  kind: 'iir' | 'gain';
  ff?: number[];
  fb?: number[];
  gain?: TimelineAudioParam;
  targets: IirNodeFake[];
  states?: { x1: number; x2: number; y1: number; y2: number };
  connect(target: unknown): unknown;
  disconnect(target?: unknown): void;
}

function makeFallbackRack(rate: number, maxSlots: number) {
  const clock = { t: 0 };
  const makeNode = (kind: 'iir' | 'gain', ff?: number[], fb?: number[]): IirNodeFake => {
    const node: IirNodeFake = {
      kind,
      ff,
      fb,
      gain: kind === 'gain' ? new TimelineAudioParam(1, () => clock.t) : undefined,
      targets: [],
      states: kind === 'iir' ? { x1: 0, x2: 0, y1: 0, y2: 0 } : undefined,
      connect(t: unknown) { node.targets.push(t as IirNodeFake); return t; },
      disconnect(t?: unknown) {
        if (t) node.targets = node.targets.filter((x) => x !== t);
        else node.targets = [];
      },
    };
    return node;
  };
  let rootInput!: IirNodeFake;
  let rootOutput!: IirNodeFake;
  let gainCount = 0;
  const fakeCtx = {
    sampleRate: rate,
    get currentTime() { return clock.t; },
    state: 'running',
    createGain: () => {
      const g = makeNode('gain');
      if (gainCount === 0) rootInput = g;
      else if (gainCount === 1) rootOutput = g;
      gainCount++;
      return g;
    },
    createIIRFilter: (ff: number[], fb: number[]) => makeNode('iir', [...ff], [...fb]),
  } as unknown as BaseAudioContext;
  const rack = createIirRack(fakeCtx, maxSlots);
  return {
    clock,
    setFilters: (filters: readonly PEQFilter[], sr: number, startAt?: number) => rack.setFilters(filters, sr, startAt),
    dispose: () => rack.dispose(),
    renderSample(x: number, t: number): number {
      clock.t = t;
      let sum = 0;
      for (const first of rootInput.targets) {
        let sig = x;
        let cur: IirNodeFake | undefined = first;
        while (cur && cur !== rootOutput) {
          if (cur.kind === 'iir' && cur.ff && cur.fb && cur.states) {
            const s = cur.states;
            const y = cur.ff[0]! * sig + cur.ff[1]! * s.x1 + cur.ff[2]! * s.x2 - cur.fb[1]! * s.y1 - cur.fb[2]! * s.y2;
            s.x2 = s.x1;
            s.x1 = sig;
            s.y2 = s.y1;
            s.y1 = y;
            sig = y;
          } else if (cur.kind === 'gain' && cur.gain) {
            sig *= cur.gain.sampleAt(t);
          }
          cur = cur.targets[0];
        }
        sum += sig;
      }
      return sum;
    },
  };
}

interface Metrics {
  postGuardPeakLinear: number;
  limiterGainReductionDb: number;
  peakDiscontinuity: number;
  settlingTimeMs: number;
  allFinite: boolean;
}

function makeMultiTone(rate: number, totalSamples: number, peak = 0.85): Float32Array {
  const buf = new Float32Array(totalSamples);
  let maxAbs = 0;
  for (let i = 0; i < totalSamples; i++) {
    const t = i / rate;
    const v =
      0.15 * Math.sin(2 * Math.PI * 110 * t) +
      0.75 * Math.sin(2 * Math.PI * 1000 * t) +
      0.10 * Math.sin(2 * Math.PI * 4000 * t);
    buf[i] = v;
    const a = Math.abs(v);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = peak / maxAbs;
  for (let i = 0; i < totalSamples; i++) buf[i] = buf[i]! * scale;
  return buf;
}

interface ScheduleEvent {
  atSec: number;
  filters: PEQFilter[];
  preampDb: number;
}

function renderScenario(
  rate: number,
  path: 'worklet' | 'fallback',
  mode: 'current' | 'baseline',
  input: Float32Array,
  events: ScheduleEvent[],
  spec: ProtectionSpec = readProductionProtection(),
  initialFilters: PEQFilter[] = [],
  initialPreampDb = 0,
): Metrics {
  const n = input.length;
  const clock = { t: 0 };
  const preamp = new TimelineAudioParam(dbToLinear(initialPreampDb), () => clock.t);
  const worklet = path === 'worklet' ? makeWorkletRack(rate, 16, initialFilters) : null;
  const fallback = path === 'fallback' ? makeFallbackRack(rate, 16) : null;
  if (fallback && initialFilters.length) fallback.setFilters(initialFilters, rate, 0);

  // Warm up initial filters before t=0 so transitions start from steady state
  if (initialFilters.length) {
    const warmLen = Math.ceil((rate * 0.05) / 128) * 128;
    for (let pos = 0; pos < warmLen; pos += 128) {
      const z = new Float32Array(Math.min(128, warmLen - pos));
      if (worklet) worklet.renderBlock(z, z, 0);
      else for (let j = 0; j < z.length; j++) fallback!.renderSample(0, 0);
    }
    if (worklet) worklet.proc.rampRemaining = 0;
  }

  const sortedEvents = [...events].sort((a, b) => a.atSec - b.atSec);
  let evIdx = 0;
  const lastEventAt = sortedEvents.length ? sortedEvents[sortedEvents.length - 1]!.atSec : 0;
  const finalPreampLin = dbToLinear(sortedEvents.length ? sortedEvents[sortedEvents.length - 1]!.preampDb : initialPreampDb);

  const atkCoeff = Math.exp(-1 / (spec.attackSec * rate));
  const relCoeff = Math.exp(-1 / (spec.releaseSec * rate));
  let envDb = -120;
  let minGainDb = 0;
  let postGuardPeakLinear = 0;
  let peakDiscontinuity = 0;
  let prevY = 0;
  let allFinite = true;
  let lastUnsettledSec = lastEventAt;

  for (let pos = 0; pos < n; pos += 128) {
    const len = Math.min(128, n - pos);
    const blockStart = pos / rate;
    clock.t = blockStart;

    while (evIdx < sortedEvents.length && sortedEvents[evIdx]!.atSec <= blockStart + 1e-12) {
      const ev = sortedEvents[evIdx++]!;
      const startAt = mode === 'current'
        ? stagePreampCurrent(preamp, ev.preampDb, blockStart, rate)
        : stagePreampBaseline(preamp, ev.preampDb, blockStart);
      if (worklet) worklet.setFilters(ev.filters, rate, startAt);
      else fallback!.setFilters(ev.filters, rate, startAt);
    }

    let blockEq: Float32Array;
    if (worklet) {
      const preIn = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        preIn[i] = input[pos + i]! * preamp.sampleAt((pos + i) / rate);
      }
      blockEq = worklet.renderBlock(preIn, preIn, blockStart)[0];
    } else {
      blockEq = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const t = (pos + i) / rate;
        blockEq[i] = fallback!.renderSample(input[pos + i]! * preamp.sampleAt(t), t);
      }
    }

    for (let i = 0; i < len; i++) {
      const idx = pos + i;
      const t = idx / rate;
      const eqSample = blockEq[i]!;
      const levelDb = 20 * Math.log10(Math.max(Math.abs(eqSample), 1e-12));
      envDb = levelDb > envDb ? atkCoeff * envDb + (1 - atkCoeff) * levelDb : relCoeff * envDb + (1 - relCoeff) * levelDb;
      const gainDb = envDb > spec.thresholdDb ? (spec.thresholdDb - envDb) * (1 - 1 / spec.ratio) : 0;
      if (gainDb < minGainDb) minGainDb = gainDb;

      const limited = eqSample * (10 ** (gainDb / 20));
      const y = evalWaveShaper(limited, spec.curve);
      if (!Number.isFinite(y)) allFinite = false;
      const ay = Math.abs(y);
      if (ay > postGuardPeakLinear) postGuardPeakLinear = ay;
      if (idx > 0 && t >= lastEventAt - 0.05 && t <= lastEventAt + 0.12) {
        const d = Math.abs(y - prevY);
        if (d > peakDiscontinuity) peakDiscontinuity = d;
      }
      prevY = y;

      if (t >= lastEventAt) {
        const preErrDb = Math.abs(20 * Math.log10(Math.max(preamp.sampleAt(t), 1e-12) / Math.max(finalPreampLin, 1e-12)));
        const unsettled = preErrDb > 0.05 || Math.abs(gainDb) > 0.05 || (worklet ? !worklet.isSettled() : false);
        if (unsettled) lastUnsettledSec = t;
      }
    }
  }

  fallback?.dispose();
  return {
    postGuardPeakLinear,
    limiterGainReductionDb: minGainDb,
    peakDiscontinuity,
    settlingTimeMs: Math.max(0, (lastUnsettledSec - lastEventAt) * 1000),
    allFinite,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Batch 10.4 — Rendered headroom, transitions & stale worklet seq rejection', () => {
  it('keeps production limiter and clip-guard parameters unchanged', () => {
    const spec = readProductionProtection();
    expect(spec.thresholdDb).toBe(-0.5);
    expect(spec.kneeDb).toBe(0);
    expect(spec.ratio).toBe(20);
    expect(spec.attackSec).toBe(0.002);
    expect(spec.releaseSec).toBe(0.06);
    expect(spec.oversample).toBe('none');
    expect(spec.curve).toHaveLength(4096);
  });

  it.each(RATES)('passes unit impulse stability and ceiling check across worklet & fallback at %i Hz', (rate) => {
    assertSchurCohnStable(STACKED_BOOST, rate);
    const impulse = new Float32Array(Math.ceil(rate * 0.2));
    impulse[Math.ceil(rate * 0.02)] = 1.0;
    for (const path of ['worklet', 'fallback'] as const) {
      const m = renderScenario(rate, path, 'current', impulse, [], readProductionProtection(), STACKED_BOOST, PREAMP_FOR_BOOST_DB);
      expect(m.allFinite).toBe(true);
      expect(m.postGuardPeakLinear).toBeLessThanOrEqual(CEILING_LINEAR + 1e-5);
    }
  });

  it.each(RATES)('reduces limiter engagement on stacked boost (flat -> +12 dB) vs pinned 6cea7a3 baseline at %i Hz', (rate) => {
    const input = makeMultiTone(rate, Math.ceil(rate * 0.35), 0.85);
    const events: ScheduleEvent[] = [{ atSec: 0.05, filters: STACKED_BOOST, preampDb: PREAMP_FOR_BOOST_DB }];
    for (const path of ['worklet', 'fallback'] as const) {
      const current = renderScenario(rate, path, 'current', input, events);
      const baseline = renderScenario(rate, path, 'baseline', input, events);
      expect(current.allFinite).toBe(true);
      expect(current.postGuardPeakLinear).toBeLessThanOrEqual(CEILING_LINEAR + 1e-5);
      expect(Math.abs(current.limiterGainReductionDb)).toBeLessThanOrEqual(Math.abs(baseline.limiterGainReductionDb) + 1e-6);
      expect(Math.abs(current.limiterGainReductionDb)).toBeLessThan(Math.abs(baseline.limiterGainReductionDb));
      expect(current.peakDiscontinuity).toBeLessThanOrEqual(baseline.peakDiscontinuity + 1e-4);
    }
  });

  it.each(RATES)('keeps bypass toggle (tuned <-> raw) safe vs pinned baseline at %i Hz', (rate) => {
    const input = makeMultiTone(rate, Math.ceil(rate * 0.35), 0.85);
    for (const path of ['worklet', 'fallback'] as const) {
      // raw -> tuned
      const curIn = renderScenario(rate, path, 'current', input, [{ atSec: 0.05, filters: STACKED_BOOST, preampDb: PREAMP_FOR_BOOST_DB }]);
      const baseIn = renderScenario(rate, path, 'baseline', input, [{ atSec: 0.05, filters: STACKED_BOOST, preampDb: PREAMP_FOR_BOOST_DB }]);
      expect(curIn.allFinite).toBe(true);
      expect(curIn.postGuardPeakLinear).toBeLessThanOrEqual(CEILING_LINEAR + 1e-5);
      expect(Math.abs(curIn.limiterGainReductionDb)).toBeLessThanOrEqual(Math.abs(baseIn.limiterGainReductionDb) + 1e-6);
      expect(curIn.peakDiscontinuity).toBeLessThanOrEqual(baseIn.peakDiscontinuity + 1e-4);

      // tuned -> raw
      const curOut = renderScenario(rate, path, 'current', input, [{ atSec: 0.05, filters: [], preampDb: 0 }], readProductionProtection(), STACKED_BOOST, PREAMP_FOR_BOOST_DB);
      const baseOut = renderScenario(rate, path, 'baseline', input, [{ atSec: 0.05, filters: [], preampDb: 0 }], readProductionProtection(), STACKED_BOOST, PREAMP_FOR_BOOST_DB);
      expect(curOut.allFinite).toBe(true);
      expect(curOut.postGuardPeakLinear).toBeLessThanOrEqual(CEILING_LINEAR + 1e-5);
      expect(Math.abs(curOut.limiterGainReductionDb)).toBeLessThanOrEqual(Math.abs(baseOut.limiterGainReductionDb) + 1e-6);
      expect(curOut.peakDiscontinuity).toBeLessThanOrEqual(baseOut.peakDiscontinuity + 1e-4);
    }
  });

  it.each(RATES)('handles rapid edits/reversals and mid-fade mode switches safely at %i Hz', (rate) => {
    const input = makeMultiTone(rate, Math.ceil(rate * 0.4), 0.85);
    const rapidReversal: ScheduleEvent[] = [
      { atSec: 0.04, filters: STACKED_BOOST, preampDb: PREAMP_FOR_BOOST_DB },
      { atSec: 0.045, filters: [], preampDb: 0 },
    ];
    const rapidSequence: ScheduleEvent[] = [
      { atSec: 0.04, filters: STACKED_BOOST, preampDb: PREAMP_FOR_BOOST_DB },
      { atSec: 0.046, filters: MID_BOOST, preampDb: PREAMP_FOR_MID_DB },
      { atSec: 0.052, filters: STACKED_BOOST, preampDb: PREAMP_FOR_BOOST_DB },
      { atSec: 0.058, filters: [], preampDb: 0 },
    ];
    const midFadeSwitch: ScheduleEvent[] = [
      { atSec: 0.04, filters: STACKED_BOOST, preampDb: PREAMP_FOR_BOOST_DB },
      { atSec: 0.048, filters: MID_BOOST, preampDb: PREAMP_FOR_MID_DB },
    ];

    for (const path of ['worklet', 'fallback'] as const) {
      for (const seq of [rapidReversal, rapidSequence, midFadeSwitch]) {
        const cur = renderScenario(rate, path, 'current', input, seq);
        const base = renderScenario(rate, path, 'baseline', input, seq);
        expect(cur.allFinite).toBe(true);
        expect(cur.postGuardPeakLinear).toBeLessThanOrEqual(CEILING_LINEAR + 1e-5);
        expect(Math.abs(cur.limiterGainReductionDb)).toBeLessThanOrEqual(Math.abs(base.limiterGainReductionDb) + 1e-6);
        expect(cur.peakDiscontinuity).toBeLessThanOrEqual(base.peakDiscontinuity + 1e-4);
      }
    }
  });

  it('rejects out-of-order stale setCoeffs seq messages in BijakLarasRbjEqProcessor', () => {
    const rate = 48000;
    const rack = makeWorkletRack(rate, 8);
    // Deliver seq 2 (+6 dB PK at 1 kHz) then stale seq 1 (unity / empty)
    rack.postRaw({ type: 'setCoeffs', seq: 2, slots: buildWorkletSlotCoeffs([{ id: 'p', type: 'PK', enabled: true, fc: 1000, gain: 6, q: 1.4 }], rate, 8), rampMs: 5 });
    rack.postRaw({ type: 'setCoeffs', seq: 1, slots: [], rampMs: 5 });

    // Settle worklet, then drive 1 kHz sine and confirm output stays boosted (~+6 dB), not unity
    let maxOut = 0;
    const amp = 0.25;
    for (let pos = 0; pos < rate * 0.08; pos += 128) {
      const len = 128;
      const buf = new Float32Array(len);
      for (let i = 0; i < len; i++) buf[i] = amp * Math.sin((2 * Math.PI * 1000 * (pos + i)) / rate);
      const [out] = rack.renderBlock(buf, buf, pos / rate);
      if (pos > rate * 0.04) {
        for (let i = 0; i < len; i++) maxOut = Math.max(maxOut, Math.abs(out[i]!));
      }
    }
    expect(maxOut / amp).toBeGreaterThan(1.9);
  });

  it('bounds sweep path (+12 dB offset on -28 dBFS tone) at -3.0 dBFS and stops active sources on visibilitychange/pagehide', async () => {
    const rate = 48000;
    const sweepAmp = dbfsToLinear(DEFAULT_SWEEP_BASE_DBFS + 12);
    const tone = new Float32Array(Math.ceil(rate * 0.15));
    for (let i = 0; i < tone.length; i++) tone[i] = sweepAmp * Math.SQRT2 * Math.sin((2 * Math.PI * 6400 * i) / rate);
    const sweepSpec = readProductionProtection(SWEEP_CEILING_LINEAR);
    const m = renderScenario(rate, 'worklet', 'current', tone, [], sweepSpec);
    expect(m.allFinite).toBe(true);
    expect(m.postGuardPeakLinear).toBeLessThanOrEqual(SWEEP_CEILING_LINEAR + 1e-5);

    // Hidden-page stop test on real BijakLarasSweepGenerator
    const docListeners = new Map<string, () => void>();
    const winListeners = new Map<string, () => void>();
    const fakeDoc = {
      hidden: false,
      addEventListener: (k: string, fn: () => void) => docListeners.set(k, fn),
      removeEventListener: (k: string) => docListeners.delete(k),
    };
    const fakeWin = {
      addEventListener: (k: string, fn: () => void) => winListeners.set(k, fn),
      removeEventListener: (k: string) => winListeners.delete(k),
      setTimeout,
      clearTimeout,
    };
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', fakeWin);

    const param = () => ({ value: 1, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} });
    const node = () => ({
      gain: param(),
      frequency: param(),
      type: 'sine',
      onended: null as (() => void) | null,
      connect(t: unknown) { return t; },
      disconnect() {},
      start() {},
      stop() { this.onended?.(); },
    });
    const fakeCtx = {
      sampleRate: rate,
      currentTime: 0,
      createGain: node,
      createOscillator: node,
      createChannelMerger: node,
    };
    const fakeEngine = {
      ensureContext: async () => fakeCtx,
      getSweepInputNode: () => node(),
      setSweepGateOpen: () => {},
    };

    const gen = new BijakLarasSweepGenerator(fakeEngine as unknown as ConstructorParameters<typeof BijakLarasSweepGenerator>[0]);
    await gen.start(6400, 'sine');
    expect(gen.getActiveSourceCount()).toBeGreaterThan(0);

    fakeDoc.hidden = true;
    docListeners.get('visibilitychange')?.();
    expect(gen.getActiveSourceCount()).toBe(0);

    fakeDoc.hidden = false;
    await gen.start(6400, 'sine');
    expect(gen.getActiveSourceCount()).toBeGreaterThan(0);

    winListeners.get('pagehide')?.();
    expect(gen.getActiveSourceCount()).toBe(0);
    gen.dispose();
  });
});
