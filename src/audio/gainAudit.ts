import type { BijakLarasAudioEngine } from './audioEngine.ts';
import type { readExports } from '../dsp/exportAudit.ts';

type Path = Pick<NonNullable<ReturnType<BijakLarasAudioEngine['captureMusicPath']>>,
  'settled'|'gains'|'branch'|'rate'|'tonal'>;

// Read AudioParam values, including ramps, in captureMusicPath order. The
// limiter and output guard are nonlinear and are never summed into static gain.
export function gainAudit(path:Path | null, rate:number, exported:ReturnType<typeof readExports>) {
  if (!path?.settled || path.rate !== rate || path.gains.length !== 5 ||
    path.gains.some(g=>!Number.isFinite(g) || g<=0)) return null;
  const {txt,poweramp} = exported;
  if (path.branch === 'preview10Band' && (path.tonal.length !== txt.filters.length ||
    path.tonal.some((f,i)=>{
      const b = txt.filters[i]!;
      return f.type!==b.type || f.enabled!==b.enabled || f.fc!==b.fc || f.q!==b.q || f.gain!==b.gain;
    }))) return null;
  const db = (i:number)=>20*Math.log10(path.gains[i]!);
  const track=db(0), makeup=db(1), preamp=db(2), match=db(3), master=db(4);
  const playback = preamp+makeup+match;
  return {branch:path.branch,track,makeup,preamp,match,master,playback,
    total:playback+track+master,txtDelta:playback-txt.preampDb,powerampDelta:playback-poweramp.preampDb};
}
