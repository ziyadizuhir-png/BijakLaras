import { consolidatePEQ, sanitizeExportConstraints, type ConsolidatePEQInput } from './consolidator.ts';

// Diagnostic tolerance only. Never change the user's band limit or audition.
export const BAND_TOLERANCE_DB = 0.05;

export function bandCountReport(input: ConsolidatePEQInput) {
  if (input.mode === 'sweepOnly') throw new Error('No tonal fit');
  const constraints = sanitizeExportConstraints(input.constraints);
  const reserved = input.mode === 'full'
    ? input.layerBFilters.filter(f => f.enabled && Math.abs(f.gain) > 1e-9) : [];
  const rows = [];
  let previous: number | null = null;
  for (let budget = reserved.length + 1; budget <= constraints.maxBands; budget++) {
    const fit = consolidatePEQ({...input, constraints:{...constraints,maxBands:budget}});
    // A fallback can change the reference curve or fold manual filters into
    // the tonal response. Neither is evidence for reducing this budget.
    const comparable = (fit.allocationStrategy === 'joint') === !!input.joint &&
      reserved.every(f => fit.filters.some(b => b.id === f.id && b.fc === Math.round(f.fc)));
    const rms = comparable ? fit.rmseDb : null;
    const improvement: number | null = previous !== null && rms !== null ? previous - rms : null;
    rows.push({budget, used:fit.bandCount, rms, improvement});
    previous = rms;
  }
  const best = Math.min(...rows.map(r => r.rms ?? Infinity));
  const near = rows.find(r => r.rms !== null && r.rms <= best + BAND_TOLERANCE_DB);
  return {rows,reserved:reserved.length,near:near?.budget};
}
