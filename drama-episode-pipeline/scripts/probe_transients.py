# -*- coding: utf-8 -*-
# 瞬态群探针：逐声道 20ms RMS 包络，打印超过「中位数×3」的窗，用于定位提示音/脚步/门音
# 用法: probe_transients.py <media> [step_ms=20] [k=3.0]
import subprocess, sys
import numpy as np

media = sys.argv[1]
step = int(sys.argv[2]) if len(sys.argv) > 2 else 20
k = float(sys.argv[3]) if len(sys.argv) > 3 else 3.0

p = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', media,
                    '-ac', '2', '-ar', '16000', '-f', 'f32le', '-'], capture_output=True)
raw = np.frombuffer(p.stdout, dtype=np.float32)
n = len(raw) // 2
a = raw.reshape(n, 2)
sr = 16000
w = int(sr * step / 1000)
for ch in range(2):
    x = a[:, ch]
    m = len(x) // w * w
    env = np.sqrt((x[:m].reshape(-1, w) ** 2).mean(axis=1))
    db = 20 * np.log10(np.maximum(env, 1e-7))
    med = np.median(db)
    thr = med + 20 * np.log10(k) if k > 1 else k
    idx = [i for i in range(len(db)) if db[i] >= thr]
    # 合并相邻窗成事件
    ev = []
    for i in idx:
        if ev and i - ev[-1][-1] <= 2:
            ev[-1].append(i)
        else:
            ev.append([i])
    print(f'ch{ch} 总时长 {n/sr:.2f}s 中位 {med:.1f}dBFS 阈值 {thr:.1f} 事件 {len(ev)}')
    for e in ev[:40]:
        pk = max(db[e])
        print(f'   {e[0]*step/1000:6.2f}-{(e[-1]+1)*step/1000:6.2f}s peak {pk:6.1f}dB')
