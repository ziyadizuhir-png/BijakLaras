import { expect,it } from 'vitest';
import { auditExport } from '../exportAudit.ts';
import { auditPEQ } from '../peqAudit.ts';
import { createLayerBFilter } from '../layerB.ts';
import { formatWaveletGraphicEQ } from '../formatter.ts';

it.each([[32000, 16000], [44100, 20000]])('audits only representable bins at %i Hz', (sampleRate, upperHz) => {
  const fit = auditPEQ({layer0Filters: [], layerA: {bass: 0, vocal: 0, treble: 0},
    layerBFilters: [], mode: 'full', sampleRate}, []);
  expect(fit.freqs.at(-1)).toBe(upperHz);
  expect(fit.error.max).toBe(0);
});

it('detects representation loss independent of the hardware fit',()=>{
  const f=createLayerBFilter('peak',6400,0,{gain:-6,q:10});
  const fit=auditPEQ({layer0Filters:[],layerA:{bass:0,vocal:0,treble:0},
    layerBFilters:[f],mode:'full'},[f]);
  const wavelet=formatWaveletGraphicEQ(fit.freqs,fit.expected);
  const exact=auditExport({filters:[f],preampDb:0},fit,wavelet,48000);
  expect(exact.txt.error.max).toBe(0);
  expect(exact.poweramp.error.max).toBe(0);
  expect(exact.wavelet.max).toBeGreaterThan(.5);
  const shifted=auditExport({filters:[f],preampDb:-.04},fit,wavelet,48000);
  expect(shifted.txt.error.max).toBeCloseTo(.04,6);
});
