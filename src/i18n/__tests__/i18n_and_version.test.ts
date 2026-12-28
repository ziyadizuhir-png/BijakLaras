import { describe, expect, it } from 'vitest';
import pkg from '../../../package.json';
import { en, getDictionary, ms } from '../index.tsx';
import { APP_VERSION, APP_VERSION_LABEL } from '../../version.ts';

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

describe('Bilingual i18n Parity (BM / EN) & Single Source of Truth Version (v1.0.2)', () => {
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

  it('matches APP_VERSION to package.json (1.0.2) and contains zero legacy v1.0.0/v1.0.1 strings in UI dictionaries', () => {
    expect(pkg.version).toBe('1.0.2');
    expect(APP_VERSION).toBe('1.0.2');
    expect(APP_VERSION_LABEL).toBe('v1.0.2');

    expect(JSON.stringify(ms)).not.toMatch(/v?1\.0\.[01]/);
    expect(JSON.stringify(en)).not.toMatch(/v?1\.0\.[01]/);
  });
});
