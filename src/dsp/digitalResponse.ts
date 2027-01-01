import type { PEQFilter } from '../types/index.ts';
import { deviation } from './accuracy.ts';
import { referenceDb } from './reference.ts';

export const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;

// Absolute stereo digital transfer, including preamp. Never pass this through
// the physical FR parser, which aligns levels and would hide a gain mismatch.
export function digitalResponse(text:string, rate:number, filters:PEQFilter[], preampDb:number) {
  if (text.length>MAX_CAPTURE_BYTES || !Number.isFinite(rate) || rate<32000) throw new Error('Invalid capture');
  const [header,...rows] = text.trim().split(/\r?\n/);
  if (header?.trim()!=='# rate='+rate) throw new Error('Wrong sample rate');
  const top = Math.min(16000,rate*.49);
  const hz:number[] = [], left:number[] = [], right:number[] = [];
  for (const row of rows) {
    const fields = row.trim().split(/\s*,\s*|\s+/);
    if (fields.length!==3 || fields.some(v=>!v || !Number.isFinite(Number(v)))) throw new Error('Invalid stereo row');
    const f = Number(fields[0]);
    const prev = hz.at(-1);
    if (f<20 || f>top || (prev!==undefined && (f<=prev || f/prev>1.05)))
      throw new Error('Invalid coverage');
    hz.push(f);
    left.push(Number(fields[1]));
    right.push(Number(fields[2]));
  }
  if (!hz.length || hz[0]!>21 || hz.at(-1)!<top-1) throw new Error('Incomplete capture');
  const grid = Float64Array.from(hz);
  const expected = referenceDb(filters,grid,rate).map(v=>v+preampDb);
  const l = deviation(grid,Float64Array.from(left),expected);
  const r = deviation(grid,Float64Array.from(right),expected);
  return l.max >= r.max ? l : r;
}
