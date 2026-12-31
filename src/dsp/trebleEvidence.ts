// Heuristic support for broad deviations, not measured statistical confidence.
// Require agreement across neighbouring bins. No contribution outside coverage.
export function trebleEvidence(hz: Float64Array, error: Float64Array, center: number,
  low: number, high: number) {
  const values: number[] = [];
  const radius = 2**(1/6);
  for (let i=0; i<hz.length; i++) {
    const h=hz[i]!;
    if (h>=low && h<=high && h>=center/radius && h<=center*radius) values.push(error[i]!);
  }
  if (values.length<5) return 0;
  values.sort((a,b)=>a-b);
  const median=values[Math.floor(values.length/2)]!;
  const spread=values[Math.floor(values.length*.75)]!-values[Math.floor(values.length*.25)]!;
  const support=values.filter(x=>x*median>0 && Math.abs(x)>.25).length/values.length;
  // A predicted dip is weaker evidence for a boost than a peak is for a cut.
  return Math.sign(median)*Math.min(1,Math.abs(median))*support**2/(1+spread)*(median>0 ? .5 : 1);
}
