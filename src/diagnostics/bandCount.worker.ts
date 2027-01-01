import { bandCountReport } from '../dsp/bandCount.ts';
import type { ConsolidatePEQInput } from '../dsp/consolidator.ts';

self.onmessage = (event: MessageEvent<ConsolidatePEQInput>) => {
  self.postMessage(bandCountReport(event.data));
};
