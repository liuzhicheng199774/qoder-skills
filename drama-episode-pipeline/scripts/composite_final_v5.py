# -*- coding: utf-8 -*-
"""终版 1920x1080 合成（板 composite_layers.py v9.1 的等比放大 + 镜5/6 插入）。
底板=SR 后 ep1_1080（1152 帧）+ 19.750s 处插 镜5 U12 卡(36帧)/镜6 片名(72帧) => 1260 帧/52.5s。
坐标：x_f=1.40625*x_b-7.5, y_f=1.40625*y_b；糊度/inset/掩码胀边/羽化一律 *1.40625。
U09t 角标本来就是成片坐标 (1504,926)@380x118，不缩放。
时间轴：板帧 f<474 -> 终帧 f；f>=474 -> 终帧 f+108（L9/L10/U09t 三窗平移 +4.5s）。
音轨由 run_final 里单独拼（ep1_r19_d01 在 19.75s 处插 4.5s 静音），本脚本只出视频流。
坑位账全部继承板版（见 后期_图层定位表_v1.md ①-⑦ + v8 fill + v9 胀掩码/底羽化 + v9.1 平滑）。
"""
import csv, json, math, os, subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageChops, ImageFilter

BASE = '/data/build/ep1_final/base_final_v5.mp4'
SR = '/data/build/ep1_sr/out'
ASSETS = '/tmp/comp/assets'
OUT = '/tmp/comp/final5'
FPS = 24.0
W, H = 1920, 1080
S = 1.40625          # 板->成片 线性系数
CUT = 474            # 镜4/镜5 边界（旧板帧号 19.750s）
SHIFT = 108          # 镜5(36)+镜6(72)
DEL0, DELN = 171, 21 # v5: 镜2 穿帮手 7.125-8.0 整段删除（板帧[171,192)）
os.makedirs(OUT, exist_ok=True)

def to_final(f):
    """旧板帧号 -> v5 终帧号：先删 21 帧，再对 >=CUT 的平移 +SHIFT。"""
    o = f - (DELN if f >= DEL0 else 0)
    return o + (SHIFT if o >= CUT - DELN else 0)

def load_quads(path, assets):
    q = {}
    with open(path) as f:
        for r in csv.DictReader(f):
            ok = r.get('ok') or r.get('corners_ok')
            if r['asset'] not in assets or ok not in ('1', '4'):
                continue
            pts = [(float(r['tlx']), float(r['tly'])), (float(r['trx']), float(r['try'])),
                   (float(r['brx']), float(r['bry'])), (float(r['blx']), float(r['bly']))]
            q.setdefault(r['asset'], {})[int(r['frame'])] = [
                (S * x - 7.5, S * y) for x, y in pts]
    return q

Q3 = load_quads('/tmp/comp/quads_v3.csv', {'L3', 'L9', 'L10'})
Q1 = load_quads('/tmp/comp/quads.csv', {'L2b'})
QUADS = dict(Q3, **Q1)

def smooth_quads(q, win=7):
    for name, d in q.items():
        fs = sorted(d)
        if len(fs) < 3:
            continue
        arr = np.array([d[f] for f in fs], np.float64)
        pad = win // 2
        ext = np.vstack([np.repeat(arr[:1], pad, 0), arr, np.repeat(arr[-1:], pad, 0)])
        sm = np.stack([ext[i:i + win].mean(0) for i in range(len(arr))])
        print('JITTER %s raw-vs-smooth mean|dev|=%.2fpx' % (name, float(np.abs(arr - sm).mean())))
        for i, f in enumerate(fs):
            d[f] = [tuple(p) for p in sm[i]]

smooth_quads(QUADS)

def find_coeffs(dst, src):
    M = []
    for (x, y), (u, v) in zip(dst, src):
        M.append([u, v, 1, 0, 0, 0, -x * u, -x * v])
        M.append([0, 0, 0, u, v, 1, -y * u, -y * v])
    b = [p for xy in dst for p in xy]
    A = np.array(M, np.float64); bb = np.array(b, np.float64)
    return tuple(np.linalg.solve(A, bb)[:8])

def sr_png(f):
    return SR + '/%04d.png' % (f + 1)   # 板 abs 帧 f(0-based) -> SR png 1-based

def region_pct(base_rgb, quad):
    m = Image.new('L', (W, H), 0)
    ImageDraw.Draw(m).polygon([(p[0], p[1]) for p in quad], fill=255)
    mm = np.asarray(m, np.bool_)
    v = base_rgb.mean(axis=2)[mm]
    return float(np.percentile(v, 5)), float(np.percentile(v, 95))

def render_event(name, asset_file, frames, blur, mode, alpha, crop=None, lo=0.4, hi=2.5,
                 inset=None, pct=95, fill=False, fill_tgt=42.0):
    asset = Image.open(os.path.join(ASSETS, asset_file)).convert('RGBA')
    if crop:
        l, t, r, b = crop
        asset = asset.crop((int(l * asset.width), int(t * asset.height),
                            int(r * asset.width), int(b * asset.height)))
    if mode == 'lum' or fill:
        ab = asset.getchannel('A').point(lambda p: 255 if p > 20 else 0).getbbox()
        if ab:
            asset = asset.crop(ab)
    frs = [f for f in frames if f in QUADS.get(name, {})]
    if not frs:
        print('%s: 无可定位帧' % name); return None
    xs = [p[0] for f in frs for p in QUADS[name][f]]
    ys = [p[1] for f in frs for p in QUADS[name][f]]
    mg = int(24 * S)
    x0 = max(0, int(min(xs) - mg)); y0 = max(0, int(min(ys) - mg))
    x1 = min(W, int(max(xs) + mg)); y1 = min(H, int(max(ys) + mg))
    size = (x1 - x0, y1 - y0)
    src = [(0, 0), (asset.width, 0), (asset.width, asset.height), (0, asset.height)]
    d = os.path.join(OUT, name); os.makedirs(d, exist_ok=True)
    ema = None; n = 0
    for f in frs:
        quad = QUADS[name][f]
        if inset:
            il, it, ir, ib = [v * S for v in inset]
            cx = sum(p[0] for p in quad) / 4.0
            cy = sum(p[1] for p in quad) / 4.0
            quad = [(p[0] + (il if p[0] < cx else -ir), p[1] + (it if p[1] < cy else -ib))
                    for p in quad]
        dst = [(px - x0, py - y0) for px, py in quad]
        coeffs = find_coeffs(src, dst)
        rgb = asset.convert('RGB').transform(size, Image.PERSPECTIVE, coeffs, Image.BILINEAR)
        a = asset.getchannel('A').transform(size, Image.PERSPECTIVE, coeffs, Image.BILINEAR)
        if fill:
            base = np.asarray(Image.open(sr_png(f)).convert('RGB')
                              .crop((x0, y0, x1, y1)), np.float32)
            mk = Image.new('L', size, 0)
            ImageDraw.Draw(mk).polygon([(px - x0, py - y0) for px, py in QUADS[name][f]], fill=255)
            mkf = np.asarray(mk.filter(ImageFilter.MaxFilter(int(25 * S) | 1))
                               .filter(ImageFilter.GaussianBlur(8)), np.float32) / 255.0
            lum = base.mean(axis=2)
            w = np.clip((lum - 105.0) / 90.0, 0.0, 1.0) * mkf
            k = np.clip(fill_tgt / np.maximum(lum, 1.0), 0.0, 1.0)[..., None]
            base = base * (1.0 - w[..., None]) + base * k * w[..., None]
            if blur > 0:
                rgb = rgb.filter(ImageFilter.GaussianBlur(blur))
                a = a.filter(ImageFilter.GaussianBlur(blur))
            ua = (np.asarray(a, np.float32) / 255.0) * alpha
            bot = max(p[1] for p in quad) - y0
            yy = np.arange(size[1], dtype=np.float32)[:, None]
            ua = ua * np.clip((bot - yy) / (18.0 * S), 0.25, 1.0)
            mix = np.asarray(rgb, np.float32)
            out = (base * (1.0 - ua[..., None]) + mix * ua[..., None]).astype(np.uint8)
            im = Image.fromarray(out).convert('RGBA')
            im.putalpha(Image.fromarray((mkf * 255).astype(np.uint8)))
            im.save(os.path.join(d, 'p_%04d.png' % n)); n += 1
            continue
        base = np.asarray(Image.open(sr_png(f)).convert('RGB'), np.float32)
        if mode == 'lum':
            p5, p95 = region_pct(base, quad)
            tgt = p5 if pct <= 50 else p95
            lum = np.asarray(rgb, np.float32).mean(axis=2)
            am = np.asarray(a, np.float32) / 255.0
            bright = (lum >= 60) & (am > 0.5)
            ap = float(np.percentile(lum[bright], 75)) if bright.any() else 1.0
            k = max(lo, min(hi, tgt / max(ap, 1.0)))
            ema = k if ema is None else 0.6 * ema + 0.4 * k
            rgb = rgb.point(lambda p: int(max(0, min(255, p * ema))))
        if blur > 0:
            rgb = rgb.filter(ImageFilter.GaussianBlur(blur))
            a = a.filter(ImageFilter.GaussianBlur(blur))
        out = rgb.convert('RGBA')
        out.putalpha(a.point(lambda p: int(p * alpha)))
        out.save(os.path.join(d, 'p_%04d.png' % n)); n += 1
    f0, f1 = frs[0], frs[-1]
    meta = dict(name=name, x=x0, y=y0, f0=f0, f1=f1, n=n, mode=mode)
    print('EVENT', meta)
    return meta

metas = []
m = render_event('L2b', 'U01b_master.png', range(149, 171), 3.5 * S, 'normal', 0.97,
                 inset=(6, 4, 6, 20), fill=True)
if m: metas.append(m)
m = render_event('L3', 'U01_master.png', range(192, 367), 9 * S, 'lum', 0.96, lo=0.5, hi=1.6)
if m: metas.append(m)
m = render_event('L9', 'P03_strip.png', range(1118, 1152), 1.5 * S, 'lum', 0.93,
                 crop=(0.20, 0.02, 0.58, 0.72), lo=0.3, hi=1.2)
if m: metas.append(m)
m = render_event('L10', 'P04_pad.png', range(1109, 1152), 2 * S, 'lum', 0.92,
                 lo=0.45, hi=1.5, pct=50)
if m: metas.append(m)

# U09t 角标：成片原生坐标；v5 时间轴整体 -0.875s（镜5/6 插在它们前面，起点 18.875+4.5=23.375）
for tag, t0 in (('t2341', 19.75 + 3.625), ('t0112', 26.15 + 3.625), ('w3', 32.00 + 3.625)):
    im = Image.open(os.path.join(ASSETS, 'U09t_%s.png' % tag))
    d = os.path.join(OUT, 'T' + tag); os.makedirs(d, exist_ok=True)
    f0, f1 = int(t0 * FPS), int((t0 + 3.0) * FPS)
    for i, f in enumerate(range(f0, f1 + 1)):
        k = min(i, f1 - f)
        out = im.copy()
        out.putalpha(im.getchannel('A').point(lambda p, kk=k: int(p * min(1.0, kk / 6.0))))
        out.save(os.path.join(d, 'p_%04d.png' % i))
    metas.append(dict(name='T' + tag, x=1504, y=926, f0=f0, f1=f1, n=f1 - f0 + 1,
                      mode='alpha', pre=True))   # pre=窗口已是终时间轴，不再 +SHIFT
    print('EVENT', metas[-1])

cmd = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-i', BASE]
for mt in metas:
    # patch 内容按旧板帧号生成；v5 映射=删帧[171,192) 后 >=CUT 再 +SHIFT。
    # U09t 三窗建窗时已按 v5 终时间轴给帧号（pre=True），不再映射。
    if mt.get('pre'):
        mt['ff0'], mt['ff1'] = mt['f0'], mt['f1']
    else:
        mt['ff0'] = to_final(mt['f0'])
        mt['ff1'] = to_final(mt['f1'])
    cmd += ['-framerate', '24', '-i', os.path.join(OUT, mt['name'], 'p_%04d.png')]
fc = []
prev = '[0:v]'
for i, mt in enumerate(metas):
    out = '[v%d]' % i
    fc.append('[%d:v]setpts=PTS-STARTPTS+%0.3f/TB[p%d]' % (i + 1, mt['ff0'] / FPS, i))
    fc.append('%s[p%d]overlay=%d:%d:enable=between(t\\,%0.3f\\,%0.3f)%s'
              % (prev, i, mt['x'], mt['y'], mt['ff0'] / FPS, (mt['ff1'] + 1) / FPS, out))
    prev = out
fc.append('%sass=/tmp/comp/s5.ass[vsub]' % prev)
cmd += ['-filter_complex', ';'.join(fc), '-map', '[vsub]',
        '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p',
        os.path.join(OUT, 'ep1_final_video.mp4')]
open(os.path.join(OUT, 'meta.json'), 'w').write(json.dumps(metas, ensure_ascii=False, indent=1))
print('FFMPEG encoding...')
subprocess.run(cmd, check=True)
print('DONE', os.path.join(OUT, 'ep1_final_video.mp4'))
