import { expect, it } from 'vitest';
import { auditSerialized, exportedBandType, fixedShelfError } from '../exportAudit.ts';
import { cascadeMagnitudeDb, consolidatePEQ, createLogGrid, DEFAULT_LAYER_A, formatAutoEqPEQ,
  formatPowerampEQJson } from '../index.ts';

const shelf = {id:'high',type:'HSC' as const,fc:1560,gain:1.7,q:.51,enabled:true};
const hz = createLogGrid();
const bands = [shelf,{...shelf,id:'low',type:'LSC' as const,fc:125,gain:2,q:.87}];

it('preserves centre frequency and shelf Q through both serialized presets',()=>{
  const fit = {filters:bands,preampDb:-3};
  expect(formatAutoEqPEQ(fit)).toContain('HSC Fc 1560 Hz Gain 1.7 dB Q 0.51');
  expect(JSON.parse(formatPowerampEQJson('test',fit))[0].bands[2]).toMatchObject({type:5,q:.51});
  const audit = auditSerialized(fit,hz,cascadeMagnitudeDb(bands,hz),-3,48000);
  expect(audit.txt.error.max).toBe(0);
  expect(audit.poweramp.error.max).toBe(0);
  expect(fixedShelfError([shelf],hz,48000)!.max).toBeGreaterThan(.1);
});

it('rejects an ambiguous shelf, unknown code or missing Q in the audit',()=>{
  for (const t of ['LS','HS','LP',6]) expect(()=>exportedBandType(t,.51)).toThrow();
  for (const q of [0,NaN,Infinity]) expect(()=>exportedBandType('HSC',q)).toThrow();
  expect(exportedBandType('PEQ',.51)).toBe('PK');
});

it('re-fits the curve for a PK-only destination before preview and export',()=>{
  const fit = consolidatePEQ({mode:'tasteOnly',layerA:DEFAULT_LAYER_A,layer0Filters:bands,
    layerBFilters:[],freqs:hz,constraints:{presetId:'custom',allowShelves:false,maxBands:10}});
  expect(fit.bandCount).toBeGreaterThan(0);
  expect(fixedShelfError(fit.filters,hz,48000)).toBeNull();
  expect(formatAutoEqPEQ(fit)).not.toMatch(/HSC|LSC/);
  const actual = cascadeMagnitudeDb(fit.filters,hz);
  const renamed = cascadeMagnitudeDb(bands.map(f=>({...f,type:'PK'})),hz);
  const desired = cascadeMagnitudeDb(bands,hz);
  const error = (curve:Float64Array)=>curve.reduce((s,v,i)=>s+(v-desired[i]!)**2,0);
  expect(error(actual)).toBeLessThan(error(renamed));
  expect(auditSerialized(fit,hz,actual,fit.preampDb,48000).poweramp.error.max).toBe(0);
});

it('resolves high-Q shelf mismatch below Nyquist without rewriting the preset', () => {
  const extreme = { ...shelf, fc: 15840, gain: 10, q: 10 };
  const before = JSON.stringify(extreme);
  const error = fixedShelfError([extreme], hz, 32000)!;
  const dense = Float64Array.from({length: 40001}, (_, i) => i * 0.4);
  const fixed = cascadeMagnitudeDb([{...extreme, q: Math.SQRT1_2}], dense, 32000);
  const delta = cascadeMagnitudeDb([extreme], dense, 32000).map((v, i) => Math.abs(v - fixed[i]!));
  expect(error.max).toBeCloseTo(Math.max(...delta), 1);
  expect(error.worstHz).toBeLessThanOrEqual(16000);
  expect(JSON.stringify(extreme)).toBe(before);
  const fit = { filters: [extreme], preampDb: -32 };
  expect(formatAutoEqPEQ(fit)).toContain('Q 10.00');
  expect(JSON.parse(formatPowerampEQJson('test', fit))[0].bands[2].q).toBe(10);
});

it('excludes mirrored samples above Nyquist from the compatibility report', () => {
  const grid = Float64Array.of(1000, 16000, 19000);
  const error = fixedShelfError([{...shelf, fc: 12000}], grid, 32000)!;
  expect(error.delta).toHaveLength(2);
  expect(error.worstHz).toBeLessThanOrEqual(16000);
});
