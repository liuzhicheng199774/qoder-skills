import sys, wave, numpy as np

def load(p):
    w = wave.open(p)
    sr = w.getframerate(); ch = w.getnchannels(); n = w.getnframes()
    d = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32)/32768.0
    d = d.reshape(-1, ch).mean(axis=1)
    w.close()
    return d, sr

def feats(p):
    d, sr = load(p)
    # voiced frames only (RMS > 20% of max rms)
    fl = 1024; hop = 256
    frames = np.stack([d[i:i+fl] for i in range(0, len(d)-fl, hop)])
    rms = np.sqrt((frames**2).mean(axis=1))
    thr = rms.max()*0.20
    sel = frames[rms > thr]
    win = np.hanning(fl)
    sp = np.abs(np.fft.rfft(sel*win, axis=1))**2
    freqs = np.fft.rfftfreq(fl, 1/sr)
    centroid = (sp*freqs).sum(1)/sp.sum(1)
    # energy above 6kHz relative to total (metallic/SSI band)
    hi = sp[:, freqs>=6000].sum(1)/sp.sum(1)
    # spectral flatness (noise-like vs tonal)
    geo = np.exp(np.mean(np.log(sp+1e-12), axis=1))
    ari = np.mean(sp, axis=1)
    flat = geo/ari
    # frame-to-frame spectral flux (jitter / stepping artifacts)
    flux = np.mean(np.sqrt(((np.diff(sp, axis=0)**2)).sum(1)))
    return dict(sr=sr, voiced=len(sel), centroid=float(np.mean(centroid)),
                hf6k=float(np.mean(hi)*100), flatness=float(np.mean(flat)), flux=float(flux))

for name, path in [("A02", sys.argv[1]), ("D01", sys.argv[2]), ("A03", sys.argv[3])]:
    print(name, path)
    for k, v in feats(path).items():
        print(f"  {k}: {v:.5f}" if isinstance(v, float) else f"  {k}: {v}")
