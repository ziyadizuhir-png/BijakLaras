import { benchmarkFilters } from '../dsp/accuracy.ts';
import { inspectImpulse } from './impulse.ts';

// A sink with zero outputs, attached only to a private test rack. No tap on
// music, microphone, or destination. Capture stereo once and retire.
const sinkCode = `
class ImpulseSink extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.pos = 0;
    this.done = false;
    this.port.onmessage = () => { this.done = true; };
    this.left = new Float32Array(options.processorOptions.size);
    this.right = new Float32Array(this.left.length);
  }
  process(inputs) {
    if (this.done) return false;
    const pair = inputs[0];
    if (!pair[0] || !pair[1]) return true;
    for (let i=0; i<pair[0].length; i++) {
      if (!this.pos && !pair[0][i] && !pair[1][i]) continue;
      this.left[this.pos] = pair[0][i];
      this.right[this.pos++] = pair[1][i];
      if (this.pos === this.left.length) {
        this.port.postMessage([this.left,this.right], [this.left.buffer,this.right.buffer]);
        this.done = true;
        return false;
      }
    }
    return true;
  }
}
registerProcessor('bijak-impulse-sink', ImpulseSink);`;

const registered = new WeakMap<AudioContext,Promise<void>>();
async function install(ctx: AudioContext) {
  const url = URL.createObjectURL(new Blob([sinkCode],{type:'application/javascript'}));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function deviceProbe(ctx:AudioContext, rack:{input:AudioNode;output:AudioNode}) {
  if (ctx.state !== 'running') throw new Error('Inactive context');
  const rate = ctx.sampleRate;
  const size = 2 ** Math.ceil(Math.log2(rate));
  const registration = registered.get(ctx) ?? install(ctx);
  registered.set(ctx,registration);
  try {
    await registration;
  } catch (error) {
    registered.delete(ctx);
    throw error;
  }
  const source = ctx.createBufferSource();
  source.buffer = ctx.createBuffer(2,size+256,rate);
  source.buffer.getChannelData(0)[128] = .125;
  source.buffer.getChannelData(1)[128] = -.0625;
  const sink = new AudioWorkletNode(ctx,'bijak-impulse-sink',{
    numberOfInputs:1, numberOfOutputs:0, processorOptions:{size},
  });
  let timeout: number | undefined;
  try {
    const samples = await new Promise<Float32Array[]>((resolve,reject)=>{
      sink.port.onmessage = e=>resolve(e.data);
      sink.onprocessorerror = ()=>reject(new Error('Probe failed'));
      timeout = window.setTimeout(()=>reject(new Error('Probe interrupted')),6000);
      source.connect(rack.input);
      rack.output.connect(sink);
      source.start(ctx.currentTime+.1);
    });
    const [l,r] = samples.map((x,i)=>inspectImpulse(x,rate,benchmarkFilters(),i ? .0625 : .125));
    return {rate,left:l!.max,right:r!.max};
  } finally {
    window.clearTimeout(timeout);
    source.disconnect();
    sink.port.postMessage('stop');
    sink.port.close();
    sink.disconnect();
  }
}
