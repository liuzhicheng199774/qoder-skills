#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""收录账：源=《数字一鸣》shots/sr_segment.py（10-27 夜 EP2 场A 实测跑通后收编为通用工具；通用工具只此一份，剧里 shots/ 留实例）。
整段像素超分：一采 mp4 --RealESRGAN x2--> lanczos 收边到目标画布，音频原样搬过来。
用途：二采 latent_upscale 会毁掉模型原生文字（10-27 实测），文字镜头改走这条像素路线。
用法: /data/venv038/bin/python sr_segment.py <src_mp4> <out_mp4> <WxH> [audio_src_mp4]
闸：输出帧数==输入帧数、画布精确等于目标、音频流存在、**音频时长==视频时长（短了自动重挂原音，仍不过即拒交）**；任一不过即非零退出。
"""
import os
import re
import shutil
import subprocess
import sys
import time

import numpy as np
import torch
from PIL import Image
from spandrel import ModelLoader

CKPT = "/model/ComfyUI/models/upscale_models/RealESRGAN_x2plus.pth"
src, out = sys.argv[1], sys.argv[2]
TW, TH = (int(x) for x in sys.argv[3].split("x"))
aud = sys.argv[4] if len(sys.argv) > 4 else src

for p in (src, aud):
    if not os.path.exists(p):
        print("缺文件：%s" % p)
        sys.exit(2)


def probe_frames(p):
    """实读帧数（不信容器 nb_frames）。"""
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
                        "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", p],
                       capture_output=True, text=True)
    return int(r.stdout.strip())


def probe_v(p):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                        "-show_entries", "stream=width,height,r_frame_rate",
                        "-of", "csv=p=0", p], capture_output=True, text=True)
    return r.stdout.strip()


def probe_a(p):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0",
                        "-show_entries", "stream=codec_name,duration",
                        "-of", "csv=p=0", p], capture_output=True, text=True)
    return r.stdout.strip()


meta = probe_v(src)
sw, sh, fps = meta.split(",")
sw, sh = int(sw), int(sh)
n_actual = probe_frames(src)
print("src %dx%d 实读帧=%d fps=%s -> 目标 %dx%d" % (sw, sh, n_actual, fps, TW, TH), flush=True)

work = out + ".work"
shutil.rmtree(work, ignore_errors=True)
os.makedirs(work + "/frames", exist_ok=True)
os.makedirs(work + "/sr", exist_ok=True)
subprocess.run(["ffmpeg", "-v", "error", "-i", src, "-vsync", "0",
                work + "/frames/%05d.png"], check=True)
nf = len([x for x in os.listdir(work + "/frames") if x.endswith(".png")])
if nf != n_actual:
    print("闸不过：解出 %d 帧 ≠ 实读 %d 帧" % (nf, n_actual))
    sys.exit(3)

sd = torch.load(CKPT, map_location="cpu")
for k in ("params_ema", "params", "state_dict"):
    if isinstance(sd, dict) and k in sd:
        sd = sd[k]
        break
model = ModelLoader().load_from_state_dict(sd).eval().to("cuda")

t0 = time.time()
for i in range(1, nf + 1):
    name = "%05d.png" % i
    im = Image.open(os.path.join(work, "frames", name)).convert("RGB")
    a = np.asarray(im).astype(np.float32) / 255.0
    t = torch.from_numpy(a).permute(2, 0, 1).unsqueeze(0).cuda()
    with torch.no_grad():
        o = model(t)
    x = o.squeeze(0).permute(1, 2, 0).cpu().float().numpy()
    x2 = Image.fromarray((np.clip(x, 0, 1) * 255.0 + 0.5).astype(np.uint8))
    x2.resize((TW, TH), Image.LANCZOS).save(os.path.join(work, "sr", name))
    if i % 50 == 0 or i == nf:
        print("  %d/%d  %.1fs/帧  ETA %.0fs" % (i, nf, (time.time() - t0) / i,
                                                (time.time() - t0) / i * (nf - i)), flush=True)

cmd = ["ffmpeg", "-v", "error", "-framerate", "24", "-i", work + "/sr/%05d.png",
       "-i", aud, "-map", "0:v:0", "-map", "1:a:0?", "-c:v", "libx264", "-preset", "medium",
       "-crf", "14", "-pix_fmt", "yuv420p", "-r", "24", "-frames:v", str(nf),
       "-c:a", "copy", "-movflags", "+faststart", out, "-y"]
subprocess.run(cmd, check=True)
shutil.rmtree(work, ignore_errors=True)

o_meta = probe_v(out)
o_n = probe_frames(out)
a_info = probe_a(out)
print("出 %s · %s · 实读帧=%s · 音频=%s · md5=%s" % (
    out, o_meta, o_n, a_info or "无",
    subprocess.run(["md5sum", out], capture_output=True, text=True).stdout.split()[0][:16]))
if o_meta.split(",")[0] != str(TW) or o_meta.split(",")[1] != str(TH) or o_n != nf:
    print("闸不过：输出画布/帧数对不上（期望 %dx%d / %d 帧）" % (TW, TH, nf))
    sys.exit(4)
if not a_info:
    print("闸不过：输出没有音频流")
    sys.exit(5)

# 闸6（10-27 新增，实测病）：`-frames:v` + `-c:a copy` 回编会静默少挂 AAC 包
#   （seg9_sr 12.25→9.376s、seg5_sr_v2 8.0→5.12s，各掉约 90 包≈2.88s），
#   而上面的"音频流存在"闸对此完全无感 ⇒ 音频时长必须与视频等长，短了就自动重挂原音。
def audio_dur(p):
    # 只认【音频流自己的】duration——容器 format duration 会被视频轨撑着，
    # 实测坏片 seg9_sr：stream=9.376 / format=12.250，取 max 会把病读成好（方向自检当场抓出）。
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0",
                        "-show_entries", "stream=duration",
                        "-of", "default=noprint_wrappers=1:nokey=1", p],
                       capture_output=True, text=True)
    try:
        d = float(r.stdout.strip().splitlines()[0])
        if d > 0:
            return d
    except (ValueError, IndexError):
        pass
    # 兜底：真解一遍音频，取 ffmpeg 汇报的最后 time=（有些容器不写 stream duration）
    r2 = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-map", "0:a", "-f", "null", "-"],
                        capture_output=True, text=True)
    ts = re.findall(r"time=(\d+):(\d+):(\d\d)\.(\d\d)", r2.stderr)
    if not ts:
        return 0.0
    h, m, s, cs = ts[-1]
    return int(h) * 3600 + int(m) * 60 + int(s) + int(cs) / 100.0

want = nf / 24.0
got = audio_dur(out)
if abs(got - want) > 0.06:
    print("闸不过：音频 %.3fs ≠ 视频 %.3fs（差 %.0fms）⇒ 自动重挂原音" % (got, want, (want - got) * 1000), flush=True)
    fix = out + ".fix"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", out, "-i", aud,
                    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "copy",
                    "-movflags", "+faststart", fix], check=True)
    got2 = audio_dur(fix)
    if abs(got2 - want) > 0.06:
        print("闸不过：重挂后仍 %.3fs ≠ %.3fs，坏片不交付" % (got2, want))
        sys.exit(6)
    os.replace(fix, out)
    a_info = probe_a(out) + " /重挂 %.3fs" % got2
    print("  已重挂原音 · %.3fs" % got2, flush=True)
print("OK")
