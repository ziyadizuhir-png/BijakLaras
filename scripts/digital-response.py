"""Generate a probe or convert an actual stereo digital loopback WAV into Bijak Laras TXT.

python3 scripts/digital-response.py probe 48000 probe.wav
python3 scripts/digital-response.py analyse 48000 eq-on.wav capture.txt

Use a digital path with physical output muted. Load the exported preset in
the external player. Disable normalization and other effects. Capture at unity
gain without resampling or trimming the tail. The app compares both channels
against the selected PEQ plus preamp. Requires NumPy and SciPy.
"""
import argparse

import numpy as np
from scipy.io import wavfile


def analyse(path, rate):
    fs, audio = wavfile.read(path)
    if fs != rate or audio.ndim != 2 or audio.shape[1] != 2 or not 2*rate <= len(audio) <= 30*rate:
        raise ValueError("Expected 2–30 seconds of stereo at the specified rate")
    if audio.dtype.kind == "i":
        audio = audio.astype(float) / (2 ** (audio.dtype.itemsize * 8 - 1))
    elif audio.dtype.kind != "f":
        raise ValueError("Expected signed PCM or float")
    peaks = np.abs(audio).max(axis=0)
    if not np.all(np.isfinite(audio)) or peaks.min() == 0 or peaks.max() >= 1:
        raise ValueError("Silent, clipped or invalid channel")
    if np.abs(audio[-rate//4:]).max() > 1e-4:
        raise ValueError("Incomplete decay or excessive background signal")
    # Delay adds phase but does not change the magnitude of a complete response.
    n = 1 << (len(audio)-1).bit_length()
    top = min(16000, .49 * rate)
    bins = np.rint(np.geomspace(20, top, 4097) * n/rate)
    bins = np.unique(np.clip(bins, np.ceil(20*n/rate), np.floor(top*n/rate)).astype(int))
    magnitude = np.abs(np.fft.rfft(audio, n, axis=0)[bins]) / .125
    if np.any(magnitude <= 0):
        raise ValueError("Zero response")
    return np.column_stack((bins*rate/n, 20*np.log10(magnitude)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["probe", "analyse"])
    parser.add_argument("rate", type=int, choices=[32000, 44100, 48000, 88200, 96000, 176400, 192000])
    parser.add_argument("file")
    parser.add_argument("output", nargs="?")
    args = parser.parse_args()
    if args.action == "probe":
        if args.output:
            parser.error("Specify only a destination WAV for the probe")
        samples = np.zeros((args.rate*6, 2), dtype=np.float32)
        samples[args.rate] = .125
        with open(args.file, "xb") as output:
            wavfile.write(output, args.rate, samples)
    else:
        if not args.output:
            parser.error("Specify a destination TXT")
        data = analyse(args.file, args.rate)
        with open(args.output, "x", encoding="utf8") as output:
            np.savetxt(output, data, fmt="%.9f", header=f"rate={args.rate}")
