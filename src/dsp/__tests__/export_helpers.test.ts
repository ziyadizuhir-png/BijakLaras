import { describe, expect, it } from 'vitest';
import type { LayerBFilter, PEQFilter } from '../../types/index.ts';
import {
  buildMySoundTargetFilename,
  buildMySoundTargetTxt,
  buildPeqFilename,
  buildWaveletFilename,
  cascadeMagnitudeDb,
  computeModeResponseForWavelet,
  computeMySound,
  createDefaultTargetRegistry,
  createLogGrid,
  DEFAULT_DF_MODIFIER,
  DEFAULT_LAYER_A,
  formatWaveletGraphicEQ,
  getTargetReferenceForRig,
  layerAToFilters,
  parseCustomDFTarget,
  resolveBaseTarget,
  sanitizeExportFilename,
} from '../index.ts';

describe('Phase 5: Export filename sanitizers & Wavelet/Target builders', () => {
  it('sanitizes unsafe filename characters, spaces, unicode, and empty strings cleanly', () => {
    expect(sanitizeExportFilename('Moondrop / Blessing: 3* (BK-5128)?')).toBe(
      'moondrop-blessing-3-bk-5128',
    );
    expect(sanitizeExportFilename('   "Truthear"   Hexa|Pro  ')).toBe('truthear-hexa-pro');
    expect(sanitizeExportFilename('Sennheiser IE 600 — Tip M')).toBe('sennheiser-ie-600-tip-m');
    expect(sanitizeExportFilename('   ///   ')).toBe('iem');
    expect(sanitizeExportFilename('')).toBe('iem');

    expect(buildPeqFilename('Moondrop Dots', 'full')).toBe('moondrop-dots-penuh-peq.txt');
    expect(buildPeqFilename('Moondrop Dots', 'tasteOnly')).toBe('moondrop-dots-laras-peq.txt');
    expect(buildPeqFilename('Moondrop Dots', 'sweepOnly')).toBe('moondrop-dots-peak-dip-peq.txt');

    expect(buildWaveletFilename('Moondrop Dots', 'full')).toBe('moondrop-dots-penuh-wavelet.txt');
    expect(buildWaveletFilename('Moondrop Dots', 'tasteOnly')).toBe(
      'moondrop-dots-laras-wavelet.txt',
    );
    expect(buildWaveletFilename('Moondrop Dots', 'sweepOnly')).toBe(
      'moondrop-dots-peak-dip-wavelet.txt',
    );

    expect(buildMySoundTargetFilename('BK-5128')).toBe('bijak-laras-mysound-bk-5128.txt');
    expect(buildMySoundTargetFilename('IEC-711')).toBe('bijak-laras-mysound-iec-711.txt');
  });

  it('computes exact mode-specific responses for Wavelet 127-band GraphicEQ with all values <= 0.0 dB', () => {
    const freqs = createLogGrid();
    const layer0: PEQFilter[] = [
      { id: 'l0-1', enabled: true, type: 'PK', fc: 250, gain: -2.0, q: 1.4 },
    ];
    const layerA = { ...DEFAULT_LAYER_A, bass: 3.0, treble: 2.0 };
    const layerB: LayerBFilter[] = [
      { id: 'lb-1', enabled: true, type: 'PK', kind: 'peak', fc: 7800, gain: -4.0, q: 6.0 },
      { id: 'lb-2', enabled: false, type: 'PK', kind: 'dip', fc: 10000, gain: 2.5, q: 3.0 },
    ];

    const fullResp = computeModeResponseForWavelet({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'full',
    });
    const tasteResp = computeModeResponseForWavelet({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'tasteOnly',
    });
    const sweepResp = computeModeResponseForWavelet({
      layer0Filters: layer0,
      layerA,
      layerBFilters: layerB,
      freqs,
      mode: 'sweepOnly',
    });

    const expectedTaste = cascadeMagnitudeDb([...layer0, ...layerAToFilters(layerA)], freqs);
    const expectedSweep = cascadeMagnitudeDb(layerB, freqs);

    for (let i = 0; i < freqs.length; i++) {
      expect(tasteResp[i]!).toBeCloseTo(expectedTaste[i]!, 8);
      expect(sweepResp[i]!).toBeCloseTo(expectedSweep[i]!, 8);
      expect(fullResp[i]!).toBeCloseTo(expectedTaste[i]! + expectedSweep[i]!, 8);
    }

    // Format all 3 modes into Wavelet 127-band GraphicEQ and verify syntax & ceiling <= 0.0 dB
    for (const resp of [fullResp, tasteResp, sweepResp]) {
      const wavelet = formatWaveletGraphicEQ(freqs, resp);
      expect(wavelet.startsWith('GraphicEQ: ')).toBe(true);
      const pairs = wavelet.replace('GraphicEQ: ', '').split('; ');
      expect(pairs.length).toBe(127);
      for (const pair of pairs) {
        const [, gainStr] = pair.split(' ');
        const g = Number(gainStr);
        expect(Number.isFinite(g)).toBe(true);
        expect(g).toBeLessThanOrEqual(0.0001);
      }
    }
  });

  it('exports My Sound target .txt that round-trips cleanly via parseCustomDFTarget (48 PPO, 1 kHz = 0 dB)', () => {
    const reg = createDefaultTargetRegistry();
    const base5128 = resolveBaseTarget(getTargetReferenceForRig(reg, 'BK-5128'), DEFAULT_DF_MODIFIER);

    const mySound = computeMySound(
      [
        {
          iemId: 'iem-1',
          sessionId: 's-1',
          rigType: 'BK-5128',
          rawFR: base5128,
          layer0Filters: [],
          layerA: { ...DEFAULT_LAYER_A, bass: 2.5, treble: 1.5 },
          layerB: [],
          qualityWeight: 1.0,
          blindVerified: true,
          confirmedAt: 1700000000000,
        },
      ],
      'BK-5128',
      base5128,
    );

    const txt = buildMySoundTargetTxt(mySound, {
      targetName: 'IEF Preference 2025 5128',
      targetChecksum: 'abcd1234',
      exportedAt: 1700000000000,
    });

    expect(txt).toContain('# Rig: BK-5128');
    expect(txt).toContain('# Checksum Asas: abcd1234');
    expect(txt).toContain('Freq\tSPL');

    const reparsed = parseCustomDFTarget(txt, 'BK-5128', 'My Sound Roundtrip', 'final_base_target');
    expect(reparsed.curve.ppo).toBe(48);
    expect(reparsed.curve.freqs.length).toBe(mySound.freqs.length);

    const idx1k = reparsed.curve.freqs.findIndex((f) => Math.abs(f - 1000) < 15);
    expect(Math.abs(reparsed.curve.spl[idx1k]!)).toBeLessThan(0.05);

    for (let i = 0; i < reparsed.curve.spl.length; i++) {
      expect(Number.isFinite(reparsed.curve.spl[i]!)).toBe(true);
      expect(Math.abs(reparsed.curve.spl[i]! - mySound.mySound[i]!)).toBeLessThan(0.05);
    }
  });

  it('defensively caps active Layer B filters at 10 in computeModeResponseForWavelet', () => {
    const freqs = createLogGrid();
    const twelveFilters: LayerBFilter[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `lb-${idx}`,
      enabled: true,
      type: 'PK',
      kind: 'peak',
      fc: 4000 + idx * 600,
      gain: -3.0,
      q: 6.0,
    }));

    const resp = computeModeResponseForWavelet({
      layer0Filters: [],
      layerA: DEFAULT_LAYER_A,
      layerBFilters: twelveFilters,
      freqs,
      mode: 'sweepOnly',
    });
    const expectedFirst10 = cascadeMagnitudeDb(twelveFilters.slice(0, 10), freqs);
    for (let i = 0; i < freqs.length; i++) {
      expect(resp[i]!).toBeCloseTo(expectedFirst10[i]!, 8);
    }
  });
});
