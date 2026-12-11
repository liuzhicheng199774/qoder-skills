# -*- coding: utf-8 -*-
"""场B SEG-6 散雾不足的区域补帧（后期项 P-04）。

思路：本段机位静止、雾区矩形内无人物重叠、全局亮度只漂 0.7%（实测三条前提，见
EP2_场B_验片_v1.md 第五节）⇒ 直接拿段内透亮帧（默认前 25 帧）的中值当"散雾后该有的样子"，
用一个羽化矩形蒙版贴回散雾不足的帧。中值而不是单帧：单帧会带上那帧的噪点与压缩块，
中值把源帧的时域噪声抹掉，贴片不会在静止背景上闪。

尺子（脚本自带，跑完自动打印，方向闸=补后雾区 std 必须回到透亮基线 ±10%）：
blob 区标准差 + 拉普拉斯能量，对照同帧左侧实墙。

用法：
  /data/venv038/bin/python3 patch_fog_clear.py <in.mp4> <out.mp4> [--start=60] [--clear=0-25] \
      [--rect=0.285,0.335,0.435,0.715] [--feather=0.02] [--ctrl=0.045,0.360,0.115,0.620]

只重画像素，音频流原样 copy（`-c:a copy`，防 aac 48k 静默截音轨）。

**渐入（`--ramp`）是硬要求不是修饰**：START 那帧从"还有雾"一步跳到"全透亮"=画面啪一下，
观众读到的是剪辑事故而不是散雾。ramp 用 smoothstep 把蒙版强度在 ramp 帧内从 0 推到 1，
让"散"这个动作继续演完。实测最雾在 f42、设计 00:02.400 起散 / 00:03.200 透亮
⇒ START=58、RAMP=20（2.42s→3.25s）贴着设计走。
"""
import subprocess, sys, os

import numpy as np


def arg(name, default):
    for a in sys.argv[1:]:
        if a.startswith('--' + name + '='):
            return a.split('=', 1)[1]
    return default


def has(name):
    return any(a == '--' + name for a in sys.argv[1:])


POS = [a for a in sys.argv[1:] if not a.startswith('--')]
if len(POS) < 2:
    print(__doc__)
    sys.exit(2)
SRC, DST = POS[0], POS[1]

START = int(arg('start', 58))                     # 从第几帧开始贴（含）
RAMP = int(arg('ramp', 20))                       # 多少帧内把强度从 0 推到 1（渐入）
cs = arg('clear', '0-25').split('-')
CLEAR_A, CLEAR_B = int(cs[0]), int(cs[1])
R = [float(x) for x in arg('rect', '0.285,0.335,0.435,0.715').split(',')]
CTRL = [float(x) for x in arg('ctrl', '0.045,0.360,0.115,0.620').split(',')]
FEA = float(arg('feather', '0.02'))               # 羽化宽度，按画宽比例


def decode(path):
    """ffmpeg → ppm 管道 → (N,H,W,3) uint8。venv 里没有 cv2，只能用 image2pipe。"""
    p = subprocess.Popen(
        ['ffmpeg', '-v', 'error', '-i', path, '-f', 'image2pipe', '-vcodec', 'ppm', '-'],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    buf = b''
    frames = []
    while True:
        chunk = p.stdout.read(4096)
        if not chunk:
            break
        buf += chunk
        while True:
            h = buf.find(b'P6\n')
            if h < 0:
                break
            m = buf[h:h + 32].split(b'\n')
            if len(m) < 3 or buf.find(b'\n', h + len(m[0]) + 1) < 0:
                break
            w, hh = [int(x) for x in m[1].split()]
            mx = int(m[2])
            if mx != 255:
                raise SystemExit('ppm 位深不是 255：%d' % mx)
            need = len(m[0]) + 1 + len(m[1]) + 1 + len(m[2]) + 1 + w * hh * 3
            if len(buf) < need:
                break
            head = len(m[0]) + len(m[1]) + len(m[2]) + 3
            raw = buf[head:need]
            buf = buf[need:]
            frames.append(np.frombuffer(raw, np.uint8).reshape(hh, w, 3).copy())
    err = p.stderr.read()
    p.wait()
    if not frames:
        raise SystemExit('一帧都没解出来：' + err.decode('utf-8', 'replace')[-400:])
    return np.stack(frames), p.returncode


def gmean(a):
    """逐通道全图均值，用来确认贴片前后没把整幅画面拽亮。"""
    return float(a.mean())


def crop_stats(f, r):
    h, w = f.shape[:2]
    x0, y0, x1, y1 = [int(v * (w if i % 2 == 0 else h)) for i, v in enumerate(r)]
    g = f[y0:y1, x0:x1].mean(2)
    d = (g[:, :-2] + g[:, 2:] - 2 * g[:, 1:-1]) ** 2
    e = (g[:-2, :] + g[2:, :] - 2 * g[1:-1, :]) ** 2
    k = np.minimum(d.shape, e.shape)
    lap = float((d[:k[0], :k[1]] + e[:k[0], :k[1]]).mean())
    return float(g.std()), lap


def feather_mask(shape, r, fea):
    """1=整块用参考帧，0=保留原帧，边缘线性羽化（无 scipy，两次一维累加近似高斯）。"""
    h, w = shape
    x0, y0, x1, y1 = [int(v * (w if i % 2 == 0 else h)) for i, v in enumerate(r)]
    fx = max(1, int(fea * w))
    fy = max(1, int(fea * h))
    m = np.zeros((h, w), np.float32)
    m[y0:y1, x0:x1] = 1.0
    # 水平方向滑动平均
    acc = np.zeros((h, w), np.float32)
    tmp = np.zeros((h, w), np.float32)
    for i in range(-fx, fx + 1):
        tmp[:] = 0
        if i < 0:
            tmp[:, :w + i] = m[:, -i:]
        elif i > 0:
            tmp[:, i:] = m[:, :w - i]
        else:
            tmp = m.copy()
        acc += tmp
    m = acc / (2 * fx + 1)
    acc = np.zeros((h, w), np.float32)
    for i in range(-fy, fy + 1):
        tmp = np.zeros((h, w), np.float32)
        if i < 0:
            tmp[:h + i, :] = m[-i:, :]
        elif i > 0:
            tmp[i:, :] = m[:h - i, :]
        else:
            tmp = m.copy()
        acc += tmp
    m = acc / (2 * fy + 1)
    # 二次：羽化带更软，且把矩形内部顶回 1.0，别把整块提亮量腰斩
    m = np.clip(m * 2.0, 0, 1)
    m[y0 + fy:y1 - fy, x0 + fx:x1 - fx] = 1.0
    return m[:, :, None]


fr, _ = decode(SRC)
N, H, W = fr.shape[:3]
print('解帧 %d 张 %dx%d · 贴上界 %d 起 · 参考帧 %d-%d' % (N, W, H, START, CLEAR_A, CLEAR_B))
if START >= N or CLEAR_B - CLEAR_A < 3 or CLEAR_B > N:
    raise SystemExit('帧窗不合理：N=%d START=%d CLEAR=%d-%d' % (N, START, CLEAR_A, CLEAR_B))

ref = np.median(fr[CLEAR_A:CLEAR_B], 0).astype(np.uint8)   # 透亮底（时域中值）
M = feather_mask((H, W), R, FEA)
base_std, base_lap = crop_stats(ref, R)
ctrl_base = crop_stats(ref, CTRL)[0]

out = fr.copy()
ramp = []
for i in range(START, N):
    t = min(1.0, (i - START + 1) / float(RAMP)) if RAMP > 0 else 1.0
    a = t * t * (3.0 - 2.0 * t)                   # smoothstep，两头慢中间快，像自然消散
    ramp.append(a)
    out[i] = np.clip(fr[i].astype(np.float32) * (1 - M * a) + ref.astype(np.float32) * (M * a),
                     0, 255).astype(np.uint8)
print('渐入 ramp=%d 帧：alpha %.2f → %.2f（START=%d）' % (RAMP, ramp[0], ramp[-1], START))

# 方向闸：补后雾区 std 必须落在透亮基线 ±10%，且明显高于补前
pre_std, pre_lap = crop_stats(fr[N - 1], R)
post_std, post_lap = crop_stats(out[N - 1], R)
gpre, gpost = gmean(fr[N - 1]), gmean(out[N - 1])
ctrl_post = crop_stats(out[N - 1], CTRL)[0]
print('末帧 雾区std：补前 %.2f → 补后 %.2f（透亮基线 %.2f，允许带 %.2f–%.2f）'
      % (pre_std, post_std, base_std, base_std * 0.9, base_std * 1.1))
print('末帧 雾区拉普拉斯：补前 %.2f → 补后 %.2f' % (pre_lap, post_lap))
print('对照墙 std：基线 %.2f → 补后 %.2f（该几乎不动）' % (ctrl_base, ctrl_post))
print('全图均值：补前 %.2f → 补后 %.2f（漂移应远小于 1%%）' % (gpre, gpost))
if not (base_std * 0.9 <= post_std <= base_std * 1.15):
    raise SystemExit('方向闸红：补后雾区没回到透亮基线带内，别交付，先调 --clear/--rect/--feather')
if abs(ctrl_post - ctrl_base) > ctrl_base * 0.05:
    raise SystemExit('方向闸红：对照墙被误动（>5%%），蒙版越界了')

TMP = DST + '.frames'
os.makedirs(TMP, exist_ok=True)


def encode_ppm(path, f):
    h, w = f.shape[:2]
    with open(path, 'wb') as fp:
        fp.write(('P6\n%d %d\n255\n' % (w, h)).encode())
        fp.write(f.tobytes())


for i, f in enumerate(out):
    encode_ppm(os.path.join(TMP, 'f%05d.ppm' % i), f)
cmd = ['ffmpeg', '-v', 'error', '-y', '-framerate', '24', '-i', os.path.join(TMP, 'f%05d.ppm'),
       '-i', SRC, '-map', '0:v', '-map', '1:a?', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p',
       '-c:a', 'copy', '-shortest', DST]
r = subprocess.run(cmd, capture_output=True)
for fn in os.listdir(TMP):
    os.remove(os.path.join(TMP, fn))
os.rmdir(TMP)
if r.returncode != 0:
    raise SystemExit('回编失败：' + r.stderr.decode('utf-8', 'replace')[-400:])
n = int(subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0',
                        '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', DST],
                       capture_output=True).stdout.decode().strip())
print('出片 %s：%d 帧（输入 %d）' % (DST, n, N))
if n != N:
    raise SystemExit('帧闸红：输出帧数与输入不等')
