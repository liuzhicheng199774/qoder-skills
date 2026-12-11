# -*- coding: utf-8 -*-
# 全片节奏探针：1) 逐帧差检测硬切点 2) 0.25s 粒度 RMS 包络(静音段+分段响度)
import subprocess, os, json
import numpy as np

V = '/data/build/ep1_final/ep1_final_1080.mp4'
OUT = '/tmp/comp/rhythm'
os.makedirs(OUT, exist_ok=True)

p = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', V,
                    '-vf', 'scale=320:180,format=gray', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
                   capture_output=True)
n = len(p.stdout) // (320 * 180)
arr = np.frombuffer(p.stdout, np.uint8).reshape(n, 180, 320).astype(np.float32)
print('frames', n, 'dur', round(n / 24.0, 3))
diff = np.abs(arr[1:] - arr[:-1]).mean(axis=(1, 2))
med = np.median(diff)
peaks = [i + 1 for i in range(len(diff)) if diff[i] > max(18.0, med * 6)]
cuts = []
for f in peaks:
    if cuts and f - cuts[-1][-1] <= 6:
        cuts[-1].append(f)
    else:
        cuts.append([f])
cutpts = []
for c in cuts:
    best = max(c, key=lambda f: diff[f - 1])
    cutpts.append({'frame': best, 't': round((best - 1) / 24.0, 3),
                   'jump': round(float(diff[best - 1]), 1), 'span_f': len(c)})
print('CUTS:')
for c in cutpts:
    print('  t=%6.3f f=%4d jump=%5.1f span=%d' % (c['t'], c['frame'], c['jump'], c['span_f']))
json.dump(cutpts, open(OUT + '/cuts.json', 'w'))

a = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', V,
                    '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], capture_output=True)
sig = np.frombuffer(a.stdout, np.int16).astype(np.float32) / 32768.0
win = 2000  # 0.25s
pw = (sig[:len(sig) // win * win].reshape(-1, win) ** 2).mean(axis=1)
db = 10 * np.log10(np.maximum(pw, 1e-12))
print('AUDIO windows n=%d (%.2fs)' % (len(db), len(db) * 0.25))

def runs(mask, step=0.25):
    out = []
    for i in np.flatnonzero(mask):
        if out and (i - out[-1][1]) * step <= 0.26:
            out[-1][1] = i
        else:
            out.append([i, i])
    return [(round(s * step, 2), round((e + 1) * step, 2)) for s, e in out]

print('SILENT(<-60dB) runs>=0.5s:', runs(db < -60))
print('QUIET(<-38dB) runs>=0.3s:', runs(db < -38))
seg = max(len(db) // 21, 1)
print('LEVEL per %.1fs (lin-RMS dB):' % (seg * 0.25))
for i in range(0, len(db), seg):
    b = db[i:i + seg]
    print('  %5.1f-%5.1fs rms=%6.1f max=%6.1f' % (i * 0.25, (i + len(b)) * 0.25,
          10 * np.log10(max(np.mean(10 ** (b / 10.0)), 1e-12)), b.max()))
np.save(OUT + '/db25.npy', db)
print('OK')
