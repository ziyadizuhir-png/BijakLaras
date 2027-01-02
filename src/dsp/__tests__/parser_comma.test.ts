import { describe, expect, it } from 'vitest';
import { parseFRText } from '../parser.ts';

/** Synthetic FR rows above the parser's 20-point / 100 Hz–8 kHz minimum coverage. */
function buildRows(count = 60, minHz = 20, maxHz = 20000): Array<[number, number]> {
  const rows: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const freq = minHz * Math.pow(maxHz / minHz, t);
    rows.push([freq, 80 - Math.log2(freq / 1000)]);
  }
  return rows;
}

/** Writes every value with a decimal comma, as printed by a comma-decimal locale. */
const commaDecimal = (v: number) => v.toFixed(2).replace('.', ',');
/** Writes every value with a dot decimal, as Squiglink / AutoEq / REW export. */
const dotDecimal = (v: number) => v.toFixed(2);

describe('parseFRText — decimal comma must never be read as a column separator', () => {
  it('rejects semicolon rows that use a decimal comma instead of reading "63,2" as 63 Hz / 2 dB', () => {
    const text = buildRows()
      .map(([f, s]) => `${commaDecimal(f)};${commaDecimal(s)}`)
      .join('\n');

    expect(() => parseFRText(text)).toThrow(/koma/i);
  });

  it('rejects whitespace rows that use a decimal comma', () => {
    const text = buildRows()
      .map(([f, s]) => `${commaDecimal(f)} ${commaDecimal(s)}`)
      .join('\n');

    expect(() => parseFRText(text)).toThrow(/koma/i);
  });

  it('rejects tab rows that use a decimal comma', () => {
    const text = buildRows()
      .map(([f, s]) => `${commaDecimal(f)}\t${commaDecimal(s)}`)
      .join('\n');

    expect(() => parseFRText(text)).toThrow(/koma/i);
  });

  it('names the offending line and the ambiguous value', () => {
    const rows = buildRows().map(([f, s]) => `${commaDecimal(f)};${commaDecimal(s)}`);
    // Header comment and a column-title line shift the first data row to line 3.
    const text = ['* Squiglink export', 'Freq(Hz);SPL(dB)', ...rows].join('\n');

    expect(() => parseFRText(text)).toThrow(/baris 3/i);
    expect(() => parseFRText(text)).toThrow(/20,00/);
  });

  it('refuses comma-only rows that are ambiguous between decimal and column commas', () => {
    // "63,2,80,5" is either 63.2 ; 80.5 (decimal comma) or 63 ; 2 ; 80 ; 5 (four columns).
    const text = buildRows()
      .map(([f, s]) => `${commaDecimal(f)},${commaDecimal(s)}`)
      .join('\n');

    expect(() => parseFRText(text)).toThrow(/tidak dapat ditentukan|tidak pasti/i);
  });

  it('keeps parsing semicolon rows that use a dot decimal (the documented format)', () => {
    const rows = buildRows();
    const text = rows.map(([f, s]) => `${dotDecimal(f)};${dotDecimal(s)}`).join('\n');

    const curve = parseFRText(text);
    expect(curve.freqs.length).toBe(480);
    expect(curve.minMeasuredHz).toBeCloseTo(rows[0]![0], 2);
    expect(curve.maxMeasuredHz).toBeCloseTo(rows[rows.length - 1]![0], 2);
  });

  it('keeps parsing comma-separated columns that use a dot decimal ("63.2,80.5")', () => {
    const rows = buildRows();
    const text = ['frequency,raw', ...rows.map(([f, s]) => `${dotDecimal(f)},${dotDecimal(s)}`)].join('\n');

    const curve = parseFRText(text);
    expect(curve.freqs.length).toBe(480);
    expect(curve.minMeasuredHz).toBeCloseTo(rows[0]![0], 2);
    expect(curve.maxMeasuredHz).toBeCloseTo(rows[rows.length - 1]![0], 2);
  });

  it('keeps parsing comma columns written with a space after the comma', () => {
    const rows = buildRows();
    const text = rows.map(([f, s]) => `${f.toFixed(6)}, ${s.toFixed(3)}`).join('\n');

    expect(parseFRText(text).freqs.length).toBe(480);
  });

  it.each([',-45.0,90.25', ', -45.0', ', 0, 1'])('preserves FR from dot-decimal CSV with extra fields %s', (extra) => {
    const rows = buildRows().map(([f, s]) => `${dotDecimal(f)},${dotDecimal(s)}`);
    const curve = parseFRText(rows.map(row => row + extra).join('\n'));
    expect(curve.spl).toEqual(parseFRText(rows.join('\n')).spl);
  });

  it('shows a usable tab-separated example for decimal commas', () => {
    expect(() => parseFRText('63,2\t80,5')).toThrow(/63\.2\t80\.5/);
  });

  it.each(['640,,45', '640; ;45', ',640,45', '640, ,45'])('does not shift phase into a missing field: %s', row => {
    const text = [row, ...buildRows().map(([f, s]) => `${f},${s}`)].join('\n');
    expect(() => parseFRText(text)).toThrow(/baris 1 tidak lengkap/i);
  });

  it('keeps parsing a three-column file with a phase column', () => {
    const rows = buildRows();
    const text = rows.map(([f, s]) => `${dotDecimal(f)}\t${dotDecimal(s)}\t-45.2`).join('\n');

    expect(parseFRText(text).freqs.length).toBe(480);
  });
});
