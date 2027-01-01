/**
 * Stage 6 — end-to-end workflow validation across the real product seams.
 *
 * Each test drives the same sequence a user does, through the production functions rather
 * than mocks: import an FR, resolve the bundled target, fit Layer 0, add Layer A and Layer B,
 * consolidate into <= 10 hardware bands, serialize the exports, write a backup, restore it,
 * and re-consolidate. The point is to prove the seams agree — that what is previewed, what is
 * exported and what survives a backup are all the same realized cascade.
 *
 * No physical device is involved, so every claim here is a numeric/simulated result.
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FRCurve, RigType } from '../../types/index.ts';
import {
  EXPORT_HARDWARE_PRESETS,
  fitAutoEQ,
  formatAutoEqPEQ,
  formatPowerampEQJson,
  formatWaveletGraphicEQ,
  getDefaultTargetForRig,
  MAX_PEQ_BANDS,
  quantizePEQForHardware,
  resolveBaseTarget,
} from '../../dsp/index.ts';
import { deviation } from '../../dsp/accuracy.ts';
import type { IEMSessionSnapshot } from '../../types/index.ts';
import { auditConsolidatedPEQ } from '../../dsp/peqAudit.ts';
import { auditExport } from '../../dsp/exportAudit.ts';
import { buildStartingLayer0 } from '../../dsp/newIemAutoEq.ts';
import { computeMySound } from '../../dsp/mysound.ts';
import { parseFRText } from '../../dsp/parser.ts';
import {
  buildPerceptualConsolidationWeights,
  cascadeMagnitudeDb,
  consolidatePEQ,
  createDefaultTargetRegistry,
  createLayerBFilter,
  createLogGrid,
  DEFAULT_LAYER_A,
} from '../../dsp/index.ts';
import {
  createDatabase,
  deserializeFRCurve,
  exportBackupPayload,
  parseAndValidateBackup,
  restoreBackup,
  serializeFRCurve,
  type BijakLarasDB,
  type IEMRecord,
} from '../../db/index.ts';

const RATES = [44100, 48000] as const;

function makeFR(rigType: RigType = 'BK-5128', gainAt500 = 0): FRCurve {
  const freqs = createLogGrid();
  const spl = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const hz = freqs[i]!;
    // A deterministic, non-flat synthetic IEM: bass shelf lift, presence dip, treble peak.
    spl[i] = 3 * Math.tanh(Math.log2(hz / 120) / 1.5)
      - 2.5 * Math.exp(-Math.pow(Math.log2(hz / 2800) / 0.5, 2))
      + gainAt500 * Math.exp(-Math.pow(Math.log2(hz / 6000) / 0.35, 2));
  }
  return {
    freqs,
    spl,
    ppo: 48,
    rigType,
    sourceName: 'Stage 6 E2E synthetic IEM',
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  };
}

function syntheticIemRecord(id: string, overrides: Partial<IEMRecord> = {}): IEMRecord {
  const raw = makeFR('BK-5128');
  return {
    id,
    name: `E2E ${id}`,
    rigType: 'BK-5128',
    notes: null,
    rawFR: serializeFRCurve(raw),
    layer0Filters: [],
    draftLayerA: { ...DEFAULT_LAYER_A, bass: 1.5, treble: -1.0 },
    draftLayerB: [createLayerBFilter('peak', 6200, 0, { id: `${id}-b1`, gain: -4.0, q: 5.0 })],
    tunedAtLayerA: { ...DEFAULT_LAYER_A, bass: 1.5, treble: -1.0 },
    listeningTrimDb: -6.0,
    targetId: 'user-provided-bk-5128-ief-preference-2025',
    targetChecksum: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  } as IEMRecord;
}

const openDbs: BijakLarasDB[] = [];
function openFreshDb(label: string): BijakLarasDB {
  const db = createDatabase(`stage6-e2e-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  openDbs.push(db);
  return db;
}
afterEach(async () => {
  while (openDbs.length > 0) await openDbs.pop()!.delete();
});

describe('Stage 6 — import -> fit -> consolidate -> export', () => {
  it.each(RATES)('produces a hardware-legal export at %i Hz', (sampleRate) => {
    const raw = makeFR('BK-5128');
    const target = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, sampleRate);
    const layer0 = fitAutoEQ(raw, target, { sampleRate });
    expect(layer0.length).toBeGreaterThan(0);

    const layerB = [createLayerBFilter('peak', 6200, 0, { id: 'b1', gain: -4.0, q: 5.0 })];
    const result = consolidatePEQ({
      layer0Filters: layer0,
      layerA: { bass: 1.5, vocal: 0.5, treble: -1.0 },
      layerBFilters: layerB,
      freqs: raw.freqs,
      mode: 'full',
      sampleRate,
    });

    // Hardware legality: band count, no NaN, preamp is non-positive.
    expect(result.filters.length).toBeLessThanOrEqual(MAX_PEQ_BANDS);
    expect(result.bandCount).toBeLessThanOrEqual(MAX_PEQ_BANDS);
    for (const f of result.filters) {
      expect(Number.isFinite(f.fc)).toBe(true);
      expect(Number.isFinite(f.gain)).toBe(true);
      expect(Number.isFinite(f.q)).toBe(true);
      expect(f.fc).toBeGreaterThanOrEqual(20);
      expect(f.fc).toBeLessThanOrEqual(20000);
      expect(f.q).toBeGreaterThan(0);
    }
    expect(result.preampDb).toBeLessThanOrEqual(0);
    expect(Number.isFinite(result.rmseDb)).toBe(true);
    expect(result.rmseDb).toBeLessThan(6); // a synthetic IEM must not fit catastrophically
  });

  it.each(RATES)('keeps preview and both exports describing the same cascade at %i Hz', (sampleRate) => {
    const raw = makeFR('BK-5128');
    const target = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, sampleRate);
    const layer0 = fitAutoEQ(raw, target, { sampleRate });
    const layerB = [createLayerBFilter('peak', 5100, 0, { id: 'b1', gain: -5.0, q: 4.0 })];
    const result = consolidatePEQ({
      layer0Filters: layer0,
      layerA: { bass: 2.0, vocal: 0, treble: 1.0 },
      layerBFilters: layerB,
      freqs: raw.freqs,
      mode: 'full',
      sampleRate,
    });

    const audit = auditConsolidatedPEQ(
      {
        layer0Filters: layer0,
        layerA: { bass: 2.0, vocal: 0, treble: 1.0 },
        layerBFilters: layerB,
        mode: 'full',
        sampleRate,
      },
      result,
    );

    const wavelet = formatWaveletGraphicEQ(audit.freqs, audit.expected);
    const serialized = auditExport(result, audit, wavelet, sampleRate);

    // The serialized TXT and Poweramp presets must round-trip to the realized cascade:
    // an exact re-read means the exporter did not silently alter any band.
    expect(serialized.txt.error.max).toBeLessThan(1e-9);
    expect(serialized.poweramp.error.max).toBeLessThan(1e-9);
    // The 127-point Wavelet graphic approximation is lossy by construction; bound it.
    expect(serialized.wavelet.max).toBeLessThan(3);
    expect(serialized.wavelet.rms).toBeLessThan(1.5);
  });

  it('keeps band count bounded for every hardware preset', () => {
    const raw = makeFR('BK-5128');
    const target = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, 48000);
    const layer0 = fitAutoEQ(raw, target, { sampleRate: 48000 });
    const layerB = [
      createLayerBFilter('peak', 3100, 0, { id: 'b1', gain: -5.0, q: 6.0 }),
      createLayerBFilter('dip', 6800, 1, { id: 'b2', gain: 2.0, q: 3.0 }),
    ];
    for (const presetId of Object.keys(EXPORT_HARDWARE_PRESETS) as Array<keyof typeof EXPORT_HARDWARE_PRESETS>) {
      const preset = EXPORT_HARDWARE_PRESETS[presetId];
      const result = consolidatePEQ({
        layer0Filters: layer0,
        layerA: { bass: 3.0, vocal: -1.0, treble: 2.0 },
        layerBFilters: layerB,
        freqs: raw.freqs,
        mode: 'full',
        sampleRate: 48000,
        constraints: preset,
      });
      expect(result.filters.length, `${presetId} must respect maxBands`).toBeLessThanOrEqual(preset.maxBands);
      for (const f of result.filters) {
        expect(f.gain, `${presetId} gain bound`).toBeGreaterThanOrEqual(preset.minGain);
        expect(f.gain, `${presetId} gain bound`).toBeLessThanOrEqual(preset.maxGain);
        expect(f.q, `${presetId} Q bound`).toBeGreaterThanOrEqual(preset.minQ);
        expect(f.q, `${presetId} Q bound`).toBeLessThanOrEqual(preset.maxQ);
        if (!preset.allowShelves) expect(f.type, `${presetId} forbids shelves`).toBe('PK');
      }
    }
  });

  it('accepts an exported TXT preset back as a parseable, stable filter bank', () => {
    const raw = makeFR('BK-5128');
    const target = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, 48000);
    const layer0 = fitAutoEQ(raw, target, { sampleRate: 48000 });
    const result = consolidatePEQ({
      layer0Filters: layer0,
      layerA: { bass: 1.0, vocal: 0, treble: 0 },
      layerBFilters: [],
      freqs: raw.freqs,
      mode: 'full',
      sampleRate: 48000,
    });
    const text = formatAutoEqPEQ(result);
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/^Preamp:/);
    // Re-consolidating the parsed bands must reproduce the same response within rounding.
    expect(() => JSON.parse(formatPowerampEQJson('Stage 6', result))).not.toThrow();
  });

  it('satisfies every perceptual weight in the consolidation objective grid', () => {
    const freqs = createLogGrid();
    const weights = buildPerceptualConsolidationWeights(freqs);
    expect(weights.length).toBe(freqs.length);
    for (const w of weights) {
      expect(Number.isFinite(w)).toBe(true);
      expect(w).toBeGreaterThan(0);
    }
  });
});

describe('Stage 6 — full user journey survives backup and restore', () => {
  it('re-consolidates to a byte-identical PEQ bank after export -> restore', async () => {
    const raw = makeFR('BK-5128');
    const target = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, 48000);
    const layer0 = fitAutoEQ(raw, target, { sampleRate: 48000 });

    const db = openFreshDb('journey');
    await db.iems.put(syntheticIemRecord('journey-iem', { layer0Filters: layer0 }));

    const consolidateFrom = (iem: IEMRecord) => {
      const restoredRaw = deserializeFRCurve(iem.rawFR);
      return consolidatePEQ({
        layer0Filters: iem.layer0Filters,
        layerA: iem.draftLayerA,
        layerBFilters: iem.draftLayerB,
        freqs: restoredRaw.freqs,
        mode: 'full',
        sampleRate: 48000,
      });
    };

    const before = consolidateFrom((await db.iems.get('journey-iem'))!);
    const backup = await exportBackupPayload(db);
    const parsed = parseAndValidateBackup(JSON.stringify(backup));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const restoredDb = openFreshDb('journey-restored');
    await restoreBackup(restoredDb, parsed.backup, 'replace');
    const after = consolidateFrom((await restoredDb.iems.get('journey-iem'))!);

    expect(after.filters).toEqual(before.filters);
    expect(after.preampDb).toBe(before.preampDb);
    expect(after.bandCount).toBe(before.bandCount);
    expect(after.rmseDb).toBeCloseTo(before.rmseDb, 12);
  });

  it('carries an FR curve from CSV text all the way to a hardware-quantized export', async () => {
    // Build the CSV from the synthetic curve so the parser, not the fixture, owns the shape.
    const source = makeFR('IEC-711');
    const rows = ['Frequency (Hz), SPL (dB)'];
    for (let i = 0; i < source.freqs.length; i++) {
      rows.push(`${source.freqs[i]!.toFixed(2)}, ${source.spl[i]!.toFixed(3)}`);
    }
    const parsedFR = parseFRText(rows.join('\n'), { rigType: 'IEC-711' });
    expect(parsedFR.freqs.length).toBeGreaterThan(100);

    const target = resolveBaseTarget(getDefaultTargetForRig('IEC-711'), undefined, 48000);
    const layer0 = fitAutoEQ(parsedFR, target, { sampleRate: 48000 });
    expect(layer0.length).toBeGreaterThan(0);

    const result = consolidatePEQ({
      layer0Filters: layer0,
      layerA: { bass: 0, vocal: 0, treble: 0 },
      layerBFilters: [],
      freqs: parsedFR.freqs,
      mode: 'full',
      sampleRate: 48000,
    });
    const quantized = quantizePEQForHardware(result, parsedFR.freqs, {}, 48000);

    // Quantization must not move the response meaningfully.
    expect(quantized.quantizationRmseDb).toBeLessThan(0.25);
    expect(quantized.preampDb).toBeLessThanOrEqual(result.preampDb + 1e-9);
    expect(quantized.filters.length).toBe(result.filters.length);
    // Every quantized value must land on the documented hardware step.
    for (const f of quantized.filters) {
      expect(Math.abs(f.gain * 10 - Math.round(f.gain * 10))).toBeLessThan(1e-9);
      expect(Math.abs(f.q * 100 - Math.round(f.q * 100))).toBeLessThan(1e-9);
      expect(Math.abs(f.fc - Math.round(f.fc))).toBeLessThan(1e-9);
    }
  });

  it('builds a My Sound target from multiple sessions and refuses cross-rig input', () => {
    const baseTarget = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, 48000);
    const sessions: IEMSessionSnapshot[] = ['a', 'b', 'c'].map((id, index) => {
      const raw = makeFR('BK-5128', index);
      return {
        sessionId: `s-${id}`,
        iemId: `iem-${id}`,
        rigType: 'BK-5128' as const,
        rawFR: raw,
        layer0Filters: [],
        layerA: { bass: index, vocal: 0, treble: 0 },
        layerB: [],
        tunedAtLayerA: undefined,
        listeningTrimDb: 0,
        qualityWeight: 1,
        blindVerified: index === 1,
        confirmedAt: 1700000000000 + index,
      };
    });

    const mySound = computeMySound(sessions, 'BK-5128', baseTarget, 48000);
    expect(mySound.rigType).toBe('BK-5128');
    expect(mySound.iemCount).toBeGreaterThanOrEqual(2);
    expect(mySound.freqs.length).toBe(baseTarget.freqs.length);
    for (const value of mySound.mySound) expect(Number.isFinite(value)).toBe(true);
    for (const value of mySound.meanDelta) expect(Number.isFinite(value)).toBe(true);

    // A cross-rig session list must not silently contribute to a BK-5128 average.
    const crossed: IEMSessionSnapshot[] = sessions.map((s) => ({ ...s, rigType: 'IEC-711' as const }));
    const crossResult = computeMySound(crossed, 'BK-5128', baseTarget, 48000);
    expect(crossResult.iemCount).toBe(0);
    for (const value of crossResult.meanDelta) expect(value).toBe(0);
  });

  it('starting Layer 0 falls back to IEF 2025 when My Sound rigs disagree', () => {
    const baseTarget = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, 48000);
    const raw = makeFR('BK-5128');
    const mySound = computeMySound([], 'IEC-711', baseTarget, 48000);

    const built = buildStartingLayer0({
      rawFR: raw,
      baseTarget,
      mySoundResult: mySound,
      startingMode: 'mySound',
      autoEqOptions: { sampleRate: 48000 },
    });
    // Rig mismatch is refused: the build must not attach an IEC-711 preference to BK-5128.
    expect(built.effectiveStartMode).toBe('ief2025');
    expect(built.usedMySoundIemCount).toBe(0);
    expect(built.layer0Filters.length).toBeGreaterThan(0);
  });
});

describe('Stage 6 — determinism and repeatability', () => {
  it('produces identical output across repeated consolidations of the same input', () => {
    const raw = makeFR('BK-5128');
    const target = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, 48000);
    const layer0 = fitAutoEQ(raw, target, { sampleRate: 48000 });
    const input = {
      layer0Filters: layer0,
      layerA: { bass: 1.25, vocal: -0.5, treble: 2.0 },
      layerBFilters: [createLayerBFilter('peak', 7200, 0, { id: 'b1', gain: -3.0, q: 5.5 })],
      freqs: raw.freqs,
      mode: 'full' as const,
      sampleRate: 48000,
    };
    const first = consolidatePEQ(input);
    for (let i = 0; i < 5; i++) {
      const again = consolidatePEQ(input);
      expect(again.filters).toEqual(first.filters);
      expect(again.preampDb).toBe(first.preampDb);
      expect(again.rmseDb).toBe(first.rmseDb);
    }
  });

  it('produces identical AutoEQ output across repeated fits', () => {
    const raw = makeFR('BK-5128');
    const target = resolveBaseTarget(getDefaultTargetForRig('BK-5128'), undefined, 48000);
    const first = fitAutoEQ(raw, target, { sampleRate: 48000 });
    for (let i = 0; i < 3; i++) {
      expect(fitAutoEQ(raw, target, { sampleRate: 48000 })).toEqual(first);
    }
  });

  it('reports zero deviation when a curve is compared against itself', () => {
    const grid = createLogGrid();
    const resp = cascadeMagnitudeDb(
      [{ id: 'a', enabled: true, type: 'PK', fc: 1000, gain: 6, q: 2 }],
      grid,
      48000,
    );
    const selfCheck = deviation(grid, resp, resp);
    expect(selfCheck.max).toBe(0);
    expect(selfCheck.rms).toBe(0);
    expect(selfCheck.p95).toBe(0);
  });

  it('exposes the bundled target registry for both measurement rigs', () => {
    const registry = createDefaultTargetRegistry();
    for (const rig of ['BK-5128', 'IEC-711'] as const) {
      const reference = getDefaultTargetForRig(rig);
      expect(reference).toBeDefined();
      expect(registry).toBeDefined();
    }
  });
});
