import { describe, expect, it } from 'vitest';
import pkg from '../../../package.json';
import { en, getDictionary, ms } from '../index.tsx';
import { APP_VERSION, APP_VERSION_LABEL } from '../../version.ts';
import { LAYER_A_SLIDER_ORDER, LOOP_PRESET_ORDER } from '../../features/LarasScreen.tsx';
import { shouldShowLargePeakCutAirHint } from '../../features/PeakDipSheet.tsx';

function collectKeysAndCheckValues(
  obj: Record<string, unknown>,
  prefix = '',
): { keys: string[]; emptyStrings: string[] } {
  const keys: string[] = [];
  const emptyStrings: string[] = [];

  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      keys.push(path);
      if (v.trim().length === 0) {
        emptyStrings.push(path);
      }
    } else if (typeof v === 'function') {
      keys.push(`${path}()`);
    } else if (v && typeof v === 'object') {
      const nested = collectKeysAndCheckValues(v as Record<string, unknown>, path);
      keys.push(...nested.keys);
      emptyStrings.push(...nested.emptyStrings);
    }
  }

  return { keys: keys.sort(), emptyStrings };
}

describe('Bilingual i18n Parity (BM / EN) & Single Source of Truth Version', () => {
  it('guarantees 100% key parity between ms and en dictionaries with zero empty strings', () => {
    const msScan = collectKeysAndCheckValues(ms as unknown as Record<string, unknown>);
    const enScan = collectKeysAndCheckValues(en as unknown as Record<string, unknown>);

    expect(msScan.keys).toEqual(enScan.keys);
    expect(msScan.emptyStrings).toEqual([]);
    expect(enScan.emptyStrings).toEqual([]);
    expect(msScan.keys.length).toBeGreaterThan(100);
  });

  it('switches labels cleanly between ms and en without errors', () => {
    const dictMs = getDictionary('ms');
    const dictEn = getDictionary('en');

    expect(dictMs.tabs.laras).toBe('Laras');
    expect(dictEn.tabs.laras).toBe('Tune');

    expect(dictMs.blindAB.noDifference).toBe('Tiada Beza');
    expect(dictEn.blindAB.noDifference).toBe('No Difference');

    expect(dictMs.mySoundScreen.statusProvisional).toBe('Sementara');
    expect(dictEn.mySoundScreen.statusProvisional).toBe('Provisional');

    expect(dictMs.peqCard.presetTws5Pk).toBe('TWS 5-Band PK');
    expect(dictEn.peqCard.presetTws5Pk).toBe('TWS 5-Band PK');

    // Verify dynamic formatter functions execute cleanly in both locales
    expect(dictMs.blindAB.trialProgress(2, 5)).toBe('Pusingan 2/5');
    expect(dictEn.blindAB.trialProgress(2, 5)).toBe('Trial 2/5');
    expect(dictMs.mySoundScreen.nEffBadge(2.74)).toBe('N_eff 2.7');
    expect(dictEn.mySoundScreen.nEffBadge(2.74)).toBe('N_eff 2.7');
    expect(dictMs.peakDipSheet.overlapMessage(6628, -3.2)).toContain('6,628 Hz');
    expect(dictEn.peakDipSheet.overlapMessage(6628, -3.2)).toContain('6,628 Hz');
    expect(dictMs.peakDipSheet.overlapLimitWarning(-9.1, -8)).toContain('-9.1 dB');
    expect(dictEn.peakDipSheet.overlapLimitWarning(-9.1, -8)).toContain('-9.1 dB');
  });

  it('matches APP_VERSION to package.json and contains zero legacy v1.0.x strings in UI dictionaries', () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(APP_VERSION).toBe(pkg.version);
    expect(APP_VERSION_LABEL).toBe('v' + pkg.version.replace(/^(\d+\.\d+)\.0$/, '$1'));

    expect(JSON.stringify(ms)).not.toMatch(/v?1\.0\.[0123]/);
    expect(JSON.stringify(en)).not.toMatch(/v?1\.0\.[0123]/);
  });

  it('includes concise bilingual micro-hints and Blind A/B excerpt labels', () => {
    expect(ms.blindAB.excerptLabel).toBe('Potongan Ujian');
    expect(en.blindAB.excerptLabel).toBe('Test Excerpt');
    expect(ms.peakDipSheet.peakFirstHint).toContain('peak');
    expect(en.peakDipSheet.peakFirstHint).toContain('peak');
    expect(ms.settingsSheet.osDspReminder).toContain('Dolby Atmos');
    expect(en.settingsSheet.osDspReminder).toContain('Dolby Atmos');
    expect(ms.confirmSheet.multiTrackSealTip).toContain('2–3');
    expect(en.confirmSheet.multiTrackSealTip).toContain('2–3');
  });

  it('aligns Layer A 3-slider visual order (Bass -> Vocal -> Treble) with Smart Loop pills (Full | Bass | Vocal | Treble)', () => {
    expect(LAYER_A_SLIDER_ORDER).toEqual(['bass', 'vocal', 'treble']);
    expect(LOOP_PRESET_ORDER).toEqual(['full', 'bass', 'vocal', 'treble']);
    expect(LAYER_A_SLIDER_ORDER.map((axis) => ms.laras.sliders[axis].label)).toEqual([
      'Bass',
      'Vokal',
      'Treble',
    ]);
    expect(LAYER_A_SLIDER_ORDER.map((axis) => en.laras.sliders[axis].label)).toEqual([
      'Bass',
      'Vocal',
      'Treble',
    ]);
  });

  it('shows post-peak Treble hint ONLY when saving an enabled Peak cut with gain <= -4 dB (never for small cuts or dips)', () => {
    expect(shouldShowLargePeakCutAirHint({ kind: 'peak', gain: -4.0, enabled: true })).toBe(true);
    expect(shouldShowLargePeakCutAirHint({ kind: 'peak', gain: -5.5, enabled: true })).toBe(true);

    expect(shouldShowLargePeakCutAirHint({ kind: 'peak', gain: -3.75, enabled: true })).toBe(false);
    expect(shouldShowLargePeakCutAirHint({ kind: 'peak', gain: -3.0, enabled: true })).toBe(false);
    expect(shouldShowLargePeakCutAirHint({ kind: 'peak', gain: -5.0, enabled: false })).toBe(false);
    expect(shouldShowLargePeakCutAirHint({ kind: 'dip', gain: 2.0, enabled: true })).toBe(false);
    expect(shouldShowLargePeakCutAirHint({ kind: 'dip', gain: 4.0, enabled: true })).toBe(false);

    expect(ms.peakDipSheet.largePeakCutAirHint).toBe(
      'Potongan peak besar disimpan — semak semula slider Treble jika mahu rasa lebih cerah.',
    );
    expect(en.peakDipSheet.largePeakCutAirHint).toBe(
      "Large peak cut saved — recheck the Treble slider if you'd like more brightness.",
    );
  });
});
