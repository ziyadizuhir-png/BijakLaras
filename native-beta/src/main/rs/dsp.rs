use std::f64::consts::TAU;

const BANDS: [(f64, f64); 4] = [(85., 0.707), (250., 1.), (2000., 0.8), (4800., 0.707)];

// Same normalized RBJ coefficients as src/dsp/biquad.ts. Body is experimental.
fn coeff(i: usize, gain: f64, rate: f64) -> [f64; 5] {
    let (fc, q) = BANDS[i];
    let (sin, cos) = (TAU * fc / rate).sin_cos();
    let a = 10f64.powf(gain / 40.);
    let alpha = sin / (2. * q);
    let (p, m, t) = (a + 1., a - 1., 2. * a.sqrt() * alpha);
    let [b0,b1,b2,a0,a1,a2] = match i {
        0 => [a*(p-m*cos+t),2.*a*(m-p*cos),a*(p-m*cos-t),p+m*cos+t,-2.*(m+p*cos),p+m*cos-t],
        3 => [a*(p+m*cos+t),-2.*a*(m+p*cos),a*(p+m*cos-t),p-m*cos+t,2.*(m-p*cos),p-m*cos-t],
        _ => [1.+alpha*a,-2.*cos,1.-alpha*a,1.+alpha/a,-2.*cos,1.-alpha/a],
    };
    [b0/a0,b1/a0,b2/a0,a1/a0,a2/a0]
}

// 4 smoothed gains + 2 channels x 4 bands x (x1,x2,y1,y2).
// Fixed -16 dB preamp in both modes avoids a volume jump on bypass.
fn run(pcm: &mut [i16], sr: f64, channels: usize, state: &mut [f64], gains: [f64;4]) {
    let mut filters = [[0.;5];4];
    for block in pcm.chunks_mut(32 * channels) {
        let mix = 1. - (-(block.len() as f64) / (channels as f64 * sr * 0.015)).exp();
        for i in 0..4 {
            state[i] += mix * (gains[i] - state[i]);
            filters[i] = coeff(i,state[i],sr);
        }
        for (n,sample) in block.iter_mut().enumerate() {
            let mut x = *sample as f64 * 0.15848931924611134;
            for (i,&[b0,b1,b2,a1,a2]) in filters.iter().enumerate() {
                let k = 4 + (n % channels) * 16 + i * 4;
                let y = b0*x + b1*state[k] + b2*state[k+1] - a1*state[k+2] - a2*state[k+3];
                state[k+1]=state[k]; state[k]=x;
                state[k+3]=state[k+2]; state[k+2]=y;
                x=y;
            }
            *sample = x.round() as i16;
        }
    }
}

/// # Safety
/// JNI supplies disjoint aligned writable PCM and 36-double state arrays.
#[no_mangle]
pub unsafe extern "C" fn process(p: *mut i16, len:i32, sr:i32, ch:i32, s:*mut f64,
    bass:f64, body:f64, vocal:f64, treble:f64) {
    run(std::slice::from_raw_parts_mut(p,len as usize),sr as f64,ch as usize,
        std::slice::from_raw_parts_mut(s,36),[bass,body,vocal,treble]);
}

#[test]
fn neutral_and_stereo() {
    let mut pcm = [10000,0,-10000,0];
    run(&mut pcm,48000.,2,&mut [0.;36],[0.;4]);
    assert_eq!(pcm,[1585,0,-1585,0]);
    let mut samples = [0;4096];
    samples[0]=32767;
    run(&mut samples,44100.,2,&mut [0.;36],[5.,3.,3.5,6.]);
    assert!(samples.iter().skip(1).step_by(2).all(|&v|v==0));
    assert!(samples[2..].iter().any(|&v|v!=0));
}

#[test]
fn body_gain_and_bypass() {
    for rate in [44100.,48000.,96000.] {
        let mut state = [0.;36];
        for g in [3.,-3.,0.] {
            let mut pcm:Vec<i16>=(0..rate as usize).map(|i|(16000.*(TAU*250.*i as f64/rate).sin()) as i16).collect();
            run(&mut pcm,rate,1,&mut state,[0.,g,0.,0.]);
            let peak=pcm[pcm.len()/2..].iter().max().unwrap();
            assert!((20.*(*peak as f64/16000.).log10()+16.-g).abs()<0.02);
        }
    }
}

#[test]
fn matches_typescript_rbj() {
    for line in include_str!("../../../tests/coefficients.csv").lines() {
        let v: Vec<f64> = line.split(',').map(|s| s.parse().unwrap()).collect();
        let actual = coeff(v[1] as usize, v[2], v[0]);
        for (a,b) in actual.iter().zip(&v[3..]) {
            assert!((a-b).abs() < 1e-12, "coefficient mismatch: {line}");
        }
    }
}
