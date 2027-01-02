import { expect, it } from 'vitest';
import { buildRoutingSnapshot } from '../math.ts';
import { auditConsolidatedPEQ, auditPEQ } from '../../dsp/peqAudit.ts';
import { buildIntendedTarget } from '../../dsp/intended.ts';
import { auditExport } from '../../dsp/exportAudit.ts';
import { consolidatePEQ, createLayerBFilter, EXPORT_HARDWARE_PRESETS, formatWaveletGraphicEQ,
  getDefaultTargetForRig } from '../../dsp/index.ts';

const target = getDefaultTargetForRig('BK-5128').curve;
const raw = { ...target, spl: target.spl.map((v,i) => v + (i < 100 ? 2 : 0)) };
const local = { ...createLayerBFilter('peak',6217,0), gain:-2.356, q:7.333, fc:6217.4 };

it.each([44100,48000,96000])('routes the rounded hardware cascade and exports it at %i', sampleRate => {
  for (const constraints of Object.values(EXPORT_HARDWARE_PRESETS)) {
    const input = { layerA:{bass:2,vocal:1,treble:-1}, layerBFilters:[local], layer0Filters:[],
      freqs:target.freqs, mode:'full' as const, sampleRate, constraints, joint:{raw,target} };
    const card = consolidatePEQ(input);
    expect(card.allocationStrategy).toBe('joint');
    const route = buildRoutingSnapshot({ ...input, preview10Band:true, auditionMode:'tuned', layerBBypassed:false });
    expect(route.activeBranch).toBe('preview10Band');
    const branch = route.branches.preview10Band;
    expect(branch.filters).toEqual(card.filters);
    expect(branch.preampDb).toBe(card.preampDb);
    expect(branch.filters.at(-1)).toMatchObject({fc:6217,gain:-2.4,q:7.33});
    expect(route.branches.fullEngine.filters.at(-1)?.gain).toBe(local.gain);
    const graph = auditConsolidatedPEQ(input, card);
    const exported = auditExport(card, graph, formatWaveletGraphicEQ(graph.freqs, graph.actual), sampleRate);
    for (const format of [exported.txt,exported.poweramp]) {
      expect(format.error.max).toBeLessThan(1e-8);
      expect(format.peak).toBeLessThanOrEqual(0);
    }
  }
});

it.each(['full', 'tasteOnly'] as const)('audits %s Joint Fit against its intended target', mode => {
  const input = { layerA:{bass:0,vocal:0,treble:0}, layerBFilters:[local], layer0Filters:[],
    freqs:target.freqs, sampleRate:48000, mode, joint:{raw,target} };
  const result = consolidatePEQ(input);
  expect(result.allocationStrategy).toBe('joint');
  const intent = buildIntendedTarget(input.joint, input.layerA, mode === 'full' ? [local] : [], input.sampleRate)!;
  const graph = auditConsolidatedPEQ(input, result);
  const legacy = auditPEQ(input, result.filters);
  expect(Math.abs(intent.correction[0]!)).toBeGreaterThan(1);
  expect(graph.freqs[0]).toBe(intent.prepared.freqs[0]);
  expect(graph.expected[0]).toBeCloseTo(intent.total[0]!, 8);
  expect(graph.error.delta[0]).toBeCloseTo(graph.actual[0]! - intent.total[0]!, 8);
  expect(graph.reference).toBe('joint');
  expect(graph.hasLocal).toBe(mode === 'full');
  expect(graph.actual).toEqual(legacy.actual);
  const { allocationStrategy: _, ...frozenResult } = result;
  expect(auditConsolidatedPEQ(input, frozenResult).expected).toEqual(legacy.expected);
});

it('keeps the engine reference when a requested Joint Fit falls back', () => {
  const input = { layerA:{bass:1,vocal:0,treble:0}, layerBFilters:[local], layer0Filters:[],
    freqs:target.freqs, sampleRate:48000, mode:'full' as const,
    joint:{raw:{...raw, rigType:'IEC-711' as const},target} };
  const result = consolidatePEQ(input);
  expect(result.allocationStrategy).not.toBe('joint');
  expect(auditConsolidatedPEQ(input, result).expected).toEqual(auditPEQ(input, result.filters).expected);
});

it('preserves representable custom Q boundaries after decimal quantization', () => {
  const result = consolidatePEQ({
    freqs:target.freqs, layer0Filters:[], layerA:{bass:0,vocal:0,treble:0}, mode:'sweepOnly',
    layerBFilters:[{ ...local, q:0.55 },{ ...local, id:'second', q:2.3 }],
    constraints:{presetId:'custom',minQ:0.55,maxQ:2.3},
  });
  expect(result.filters.map(f=>f.q)).toEqual([0.55,2.3]);
});

import { BijakLarasAudioEngine } from '../audioEngine.ts';
import { blindRouteReady, createBlindAuditionScope, createBlindABSession, createBlindABXSession,
  getBlindABSlotRouting, getABXSlotRouting } from '../blindAB.ts';

it('refits a locked hardware sweep and compares that PEQ against the reference in Pick and ABX', () => {
  const engine = new BijakLarasAudioEngine();
  const eqState = { layerA:{bass:2,vocal:1,treble:-1}, layerBFilters:[local], layer0Filters:[],
    freqs:target.freqs, joint:{raw,target} };
  engine.updateRouting({eqState, preview10Band:true, auditionMode:'tuned',
    exportConstraints:EXPORT_HARDWARE_PRESETS.tws5pk, loudnessMatchMode:'manual'});
  engine.engageTunedSweepLock(true);
  engine.setRefinementHeadroomLock(true,true);
  const count = engine.getConsolidationComputeCount();
  const locked = engine.getStatus().activePreampDb!;
  engine.setEqState({...eqState, layerBFilters:[{...local,gain:-4}]});
  expect(engine.getConsolidationComputeCount()).toBeGreaterThan(count);
  expect(engine.getStatus().activeBranch).toBe('preview10Band');
  expect(engine.getStatus().activePreampDb).toBeLessThanOrEqual(locked);
  engine.setRefinementHeadroomLock(false);
  engine.releaseTunedSweepLock(true);
  expect(engine.getStatus().activePreampDb!).toBeGreaterThanOrEqual(locked + 4);
  engine.updateRouting({tuningContext:'compareAB'});
  const scope = createBlindAuditionScope(engine.getStatus(),route=>engine.updateRouting(route),true);
  scope.start();
  const routes = [
    ...createBlindABSession(false).flatMap(t=>[getBlindABSlotRouting(t,'A'),getBlindABSlotRouting(t,'B')]),
    ...createBlindABXSession(false).map(t=>getABXSlotRouting(t,'X')),
  ];
  for (const route of routes) {
    scope.audition(route);
    expect(blindRouteReady(engine.getStatus(),route.auditionMode,true)).toBe(true);
    expect(blindRouteReady(engine.getStatus(),route.auditionMode)).toBe(false);
  }
  scope.restore();
  expect(engine.getStatus()).toMatchObject({activeBranch:'preview10Band',loudnessMatchMode:'manual'});
});

import { auditSerialized } from '../../dsp/exportAudit.ts';
import { referenceDb } from '../../dsp/reference.ts';

it('detects a different active rack or preamp even when both export formats agree', () => {
  const result = {filters:[{...local,fc:6217,gain:-3,q:8}],preampDb:-2};
  const hz = Float64Array.of(100,1000,6217);
  const actual = referenceDb(result.filters,hz,48000);
  for (const format of ['txt','poweramp'] as const) {
    expect(auditSerialized(result,hz,actual,-2,48000)[format].error.max).toBeLessThan(1e-6);
    expect(auditSerialized(result,hz,actual,-1,48000)[format].error.max).toBeCloseTo(1);
    expect(auditSerialized(result,hz,new Float64Array(3),-2,48000)[format].error.max).toBeCloseTo(3);
  }
});
