# -*- coding: utf-8 -*-
# 字幕-语音对账：对 v4/v5 终混音轨做 50ms RMS 包络，量 6-15s 内两句语音的起/止，
# 并打印各自字幕窗（v4: 8.55-10.65 / 11.55-14.00；v5: 7.675-9.775 / 10.675-13.125）。
import numpy as np, subprocess
SR = 32000
def load(path):
    p = subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-i',path,'-vn','-ac','1','-channel_layout','mono','-ar',str(SR),'-f','f32le','-'],capture_output=True,check=True)
    return np.frombuffer(p.stdout, np.float32)
W = int(0.05 * SR)
def speech_spans(a, t0, t1, thr_db=-38.0):
    seg = a[int(t0*SR):int(t1*SR)]
    n = len(seg)//W
    env = np.array([20*np.log10(np.sqrt((seg[i*W:(i+1)*W]**2).mean())+1e-12) for i in range(n)])
    on = env > thr_db
    spans = []
    i = 0
    while i < n:
        if on[i]:
            j = i
            while j+1 < n and (on[j+1] or (j+3 < n and on[j+3:j+6].any())):
                j += 1
            if (j-i+1)*W >= 0.3:
                spans.append((t0 + i*0.05, t0 + (j+1)*0.05))
            i = j+1
        else:
            i += 1
    return spans
for tag, path, wins in [('v4','/data/build/ep1_final/ep1_final_1080_v4.mp4',[(8.55,10.65),(11.55,14.00)]),
                        ('v5','/data/build/ep1_final/ep1_final_1080_v5.mp4',[(7.675,9.775),(10.675,13.125)])]:
    a = load(path)
    sp = speech_spans(a, 6.0, 15.0)
    print(tag, 'len=%.3f' % (len(a)/SR))
    for s, e in sp:
        print('   语音 %.3f - %.3f (%.2fs)' % (s, e, e-s))
    for w0, w1 in wins:
        print('   字幕窗 %.3f - %.3f' % (w0, w1))
