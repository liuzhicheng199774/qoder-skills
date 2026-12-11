# -*- coding: utf-8 -*-
# v5 声音层：牛马加班暗黑版配乐（70BPM、Am–C/G–F–E7 下行、每小节一个"叹息"长音 A4→G4→F4→E4、
# Bb4→A4 小二度装饰、心跳贝斯只打拍 0/2、抬升段加重量(低八度 drone+加力)不加亮度、46.125 后只留 sub+drone）
# + 悬疑钉（v4 参数原样，时间 21.30->20.425）+ foley（窗整体 -0.875）。
# 全片时间轴 v5：DUR 51.625；M0 23.375；LIFT 29.725(相对 6.35)；DROP 46.125；riser2 43.585；MEND 51.425。
import numpy as np, wave, subprocess

SR = 32000
DUR = 51.625
N = int(SR * DUR)
rng = np.random.default_rng(20261023)
BEAT = 60.0 / 70.0
BAR = 4 * BEAT
M0 = 23.375
MEND = 51.425
LIFT = 29.725 - M0    # 6.35s 起"加重量"
DROP = 46.125 - M0   # 22.75s 转私密(只留 sub+drone)

def place(buf, sig, t0):
    i0 = int(t0 * SR)
    n = min(len(sig), N - i0)
    if n > 0:
        buf[i0:i0 + n] += sig[:n]

def env_ad(n, a_ms, d_tau):
    e = np.exp(-np.arange(n) / (SR * d_tau))
    na = max(int(a_ms * SR / 1000), 1)
    e[:na] *= np.linspace(0, 1, na)
    return e

def ks(freq, n, bright=0.5, damp=0.996):
    """Karplus-Strong 拨弦；damp 高=余音长，bright<0.5=更闷"""
    if freq <= 0:
        return np.zeros(n)
    L = max(int(SR / freq), 2)
    d = rng.uniform(-1, 1, L)
    d -= d.mean()
    out = np.zeros(n)
    for i in range(n):
        out[i] = d[i % L]
        nxt = 0.5 * damp * (d[i % L] + d[(i + 1) % L])
        d[i % L] = nxt
    return out * bright if bright != 0.5 else out

def saw_chord(freqs, n, a_tau=0.9, roll=700.0):
    t = np.arange(n) / SR
    sig = np.zeros(n)
    for fq_ in freqs:
        for det in (0.9975, 1.0, 1.0033):
            ph = 2 * np.pi * fq_ * det * t
            sig += (ph / np.pi % 2) - 1
    S = np.fft.rfft(sig)
    w = np.fft.rfftfreq(n, 1 / SR)
    S /= (1 + (w / roll) ** 4)
    sig = np.fft.irfft(S, n)
    e = np.minimum(t / a_tau, 1.0)
    e *= np.exp(-np.maximum(t - a_tau, 0) * 0.15)
    return sig / (np.abs(sig).max() + 1e-9) * e

bed = np.zeros((N, 2), np.float32)

# ---------- 1) 悬疑钉 @20.425：与 v4 参数一致，仅平移 ----------
n_ms = int(1.4 * SR)
t = np.arange(n_ms) / SR
met = np.zeros(n_ms, np.float32)
for fq, tau in [(2350, 0.28), (2420, 0.26), (6490, 0.07), (11800, 0.03)]:
    met += np.sin(2 * np.pi * fq * t) * np.exp(-t / tau)
sub = np.sin(2 * np.pi * np.cumsum(np.linspace(85, 28, n_ms)) / SR) * np.exp(-t / 0.35) * 1.2
hit = rng.uniform(-1, 1, n_ms) * np.exp(-t / 0.008)
met = met + sub + hit
met *= np.exp(-t / 0.9)
met = met / np.abs(met).max() * 0.44
place(bed, np.stack([met * 0.9, met], -1).astype(np.float32), 20.425)

# ---------- 2) 暗黑配乐 ----------
mlen = int((MEND - M0) * SR)
mt = np.arange(mlen) / SR
mus = np.zeros(mlen, np.float32)

def add(sig, t0, amp):
    i0 = int(t0 * SR)
    n = min(len(sig), mlen - i0)
    if n > 0:
        mus[i0:i0 + n] += sig[:n] * amp

def midi(note):
    i = {'A': 9, 'B': 11, 'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7}[note[0]]
    if len(note) > 2 and note[1] == '#':
        i += 1
    return i + 12 * (int(note[-1]) + 1)
def fq(note):
    return 440.0 * 2 ** ((midi(note) - 69) / 12.0)

# Am – C/G – F – E7：每小节都往下走一级，E7 把属七的"悬着"留在半空不解决
CHORDS = [('A2', 'A3', 'C4', 'E4'),
          ('G2', 'C3', 'E4', 'G4'),
          ('F2', 'F3', 'A3', 'C4'),
          ('E2', 'E3', 'G#3', 'D4')]
nbars = int((MEND - M0) / BAR) + 1
drop_bar = int(DROP / BAR)          # b>=7 转私密
lift_bar = int(LIFT / BAR) + 1      # b>=2 起加重量

# 叹息长音：每小节一口气往下掉一级
SIGH = ['A4', 'G4', 'F4', 'E4']

for b in range(nbars):
    t0 = b * BAR
    ch = CHORDS[b % 4]
    if b < drop_bar:
        # pad：只在中低区，抬升段加力不加亮
        padv = saw_chord([fq(x) for x in ch], int((BAR + 0.3) * SR), roll=560.0)
        add(padv, t0, 0.085 if b >= lift_bar else 0.06)
        # 心跳贝斯：拍0 双击(咚-哒) + 拍2 单击，低音区，软饱和
        for pk, a2 in [(0.0, 1.0), (0.42, 0.55), (2.0, 0.85)]:
            nb_ = int(0.55 * SR)
            bs = np.sin(2 * np.pi * fq(ch[0]) * np.arange(nb_) / SR) * env_ad(nb_, 2, 0.16)
            bs += 0.25 * np.sign(bs) * np.abs(bs) ** 2
            add(bs, t0 + pk * BEAT, 0.36 * a2 if b >= lift_bar else 0.30 * a2)
        # 叹息长音（抬升段之后仍同一音区——苦但不是大调拨弦）
        note = SIGH[b % 4]
        dur = 2.8 if b % 4 != 3 else 3.4
        if b % 4 == 0 and b >= 1:               # Bb4->A4 小二度装饰(悲情挂音)
            ng = int(0.3 * BEAT * SR) + int(0.2 * SR)
            add(ks(fq('A#4'), ng, bright=0.45, damp=0.998), t0 - 0.3 * BEAT, 0.65)
        n_ = int(dur * BEAT * SR) + int(0.5 * SR)
        s = ks(fq(note), n_, bright=0.45, damp=0.998)
        s *= env_ad(n_, 2, 0.9)
        add(s, t0, 0.80 if b >= lift_bar else 0.85)
    else:
        # 46.125 后：只剩 sub 长音+drone 的零星回声
        n_ = int(3.0 * BEAT * SR) + int(0.6 * SR)
        s = ks(fq('E4'), n_, bright=0.40, damp=0.9985)
        add(s, t0 + (0.0 if b == drop_bar else 1.0 * BEAT), 0.20)

# 抬升段的"重量"：A1 低 drone（三次谐波都被 210Hz 滚降压住），盖过抬升~片尾
n = int((MEND - M0 - LIFT) * SR)
tt = np.arange(n) / SR
DLEN = (MEND - M0 - LIFT)
dr = np.zeros(n)
for f0_, det in ((55.0, 0.998), (55.0, 1.003), (110.0, 1.0)):
    ph = 2 * np.pi * f0_ * det * tt
    dr += (ph / np.pi % 2) - 1
S = np.fft.rfft(dr); w = np.fft.rfftfreq(n, 1 / SR)
S /= (1 + (w / 210.0) ** 4)
dr = np.fft.irfft(S, n)
g = np.interp(tt, [0, 3.0, (DROP - LIFT) - 3.0, DROP - LIFT, DLEN - 1.2, DLEN],
              [0, 1, 1, 0.42, 0.42, 0])
mus_seg = dr * g * 0.085
i0 = int(LIFT * SR)
mus[i0:i0 + len(mus_seg)] += mus_seg[:mlen - i0]

# 悬疑 riser：低通 1500Hz（v4 是 3000），只做暗涌不做闪亮点
for target in (LIFT, 43.585 - M0):
    n = int(2.0 * SR)
    t2 = np.arange(n) / SR
    r = rng.uniform(-1, 1, n) * (t2 / 2.0) ** 3
    S = np.fft.rfft(r); w = np.fft.rfftfreq(n, 1 / SR)
    S *= 1 / (1 + (w / 1500.0) ** 2)
    r = np.fft.irfft(S, n) * 0.05
    add(r, target - 2.0, 1.0)

# 混响(FFT卷积, 1.0s 指数噪声IR, 湿 28%)
dry = mus.copy()
n = int(1.0 * SR)
ir = rng.uniform(-1, 1, n) * np.exp(-np.arange(n) / (SR * 0.28))
ir /= np.abs(ir).max()
L = len(dry) + n - 1
wet = np.fft.irfft(np.fft.rfft(dry, L) * np.fft.rfft(ir, L), L)[:len(dry)]
wet /= (np.abs(wet).max() + 1e-9)
wet *= np.abs(dry).max() * 0.28
mus = dry + wet
mus *= np.clip(mt / 0.6, 0, 1)
mus *= np.clip((MEND - M0 - mt) / 1.5, 0, 1)
mus = mus / np.abs(mus).max() * 0.32
place(bed, np.stack([mus * 0.95, mus], -1).astype(np.float32), M0)

# ---------- 3) 键盘 foley（v4 同参数，窗整体 -0.875） ----------
def keyclick(vel):
    n = int((0.010 + 0.006 * vel) * SR)
    e = np.exp(-np.arange(n) / (SR * 0.0035))
    body = rng.uniform(-1, 1, n) * e
    lp = np.copy(body)
    lp[1:] = 0.55 * lp[:-1] + 0.45 * body[1:]
    click = 0.5 * body + 0.8 * lp
    return click / np.abs(click).max() * (0.35 + 0.65 * vel) * 0.5

def typing(buf, t_start, t_end, rate, gain):
    tcur = t_start
    while tcur < t_end:
        v = np.clip(rng.normal(0.6, 0.25), 0.15, 1.0)
        c = keyclick(v) * gain
        pan = rng.uniform(0.35, 0.65)
        place(buf, np.stack([c * (1 - pan), c * pan], -1).astype(np.float32), tcur)
        if rng.random() < 0.12:
            tcur += rng.uniform(0.4, 1.1)
        else:
            tcur += rng.exponential(1.0 / rate)

typing(bed, 23.725, 35.425, 5.5, 0.16)
typing(bed, 35.825, 39.925, 4.0, 0.12)
typing(bed, 40.325, 43.425, 7.0, 0.20)

# ---------- 混音 ----------
p = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i',
                    '/data/build/ep1_final/ep1_final_1080_v5_pre.mp4', '-vn', '-ac', '2',
                    '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True)
orig = np.frombuffer(p.stdout, np.float32)
n2 = len(orig) // 2
orig = orig[:n2 * 2].reshape(n2, 2)
mix = np.zeros((N, 2), np.float32)
k = min(n2, N)
mix[:k] = orig[:k] + bed[:k]
peak = np.abs(mix).max()
print('pre-limit peak %.3f rms_full %.1f dB' % (peak, 20 * np.log10(np.sqrt((mix ** 2).mean()))))
if peak > 0.89:
    mix *= 0.89 / peak
    print('scaled to peak 0.89')
i16 = (np.clip(mix, -1, 1) * 32767).astype(np.int16)
w = wave.open('/tmp/comp/final5/bed_v5.wav', 'wb')
w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
w.writeframes(i16.tobytes()); w.close()
print('OK bed_v5.wav')
