#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""收录账：源=《数字一鸣》shots/text_sr_test.py（10-27 夜 EP2 场A 探针，实测可用后收编为通用工具；通用只此一份，剧里留实例）。
文字保真对照：一采帧 864x480 经三条放大路线到 1376x768 / 1920x1080，裁卡区 4x 供肉眼验字。
路线1 lanczos 直插（对照，证明损伤来自学习式放大而非分辨率）
路线2 spandrel RealESRGAN x2 + lanczos 收边（后期 SR 路线）
路线3 现有二采 latent_upscale 产物（已知毁字，作基准）
用法: /data/venv038/bin/python text_sr_test.py <pre_png> <refined_png> <outdir>
"""
import os
import sys

import numpy as np
import torch
from PIL import Image
from spandrel import ModelLoader

pre_png, ref_png, outdir = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(outdir, exist_ok=True)
CKPT = "/model/ComfyUI/models/upscale_models/RealESRGAN_x2plus.pth"

im = Image.open(pre_png).convert("RGB")
W, H = im.size
print("pre %dx%d" % (W, H), flush=True)

# 1) lanczos -> 1376x768
l1 = im.resize((1376, 768), Image.LANCZOS)
l1.save(os.path.join(outdir, "r1_lanczos_1376.png"))
# 1b) lanczos -> 1920x1080
im.resize((1920, 1080), Image.LANCZOS).save(os.path.join(outdir, "r1_lanczos_1920.png"))

# 2) RealESRGAN x2 -> 1728x960 -> 1376 / 1920
sd = torch.load(CKPT, map_location="cpu")
for key in ("params_ema", "params", "state_dict"):
    if isinstance(sd, dict) and key in sd:
        sd = sd[key]
        break
model = ModelLoader().load_from_state_dict(sd).eval().to("cuda")
a = np.asarray(im).astype(np.float32) / 255.0
t = torch.from_numpy(a).permute(2, 0, 1).unsqueeze(0).cuda()
with torch.no_grad():
    o = model(t)
x2 = o.squeeze(0).permute(1, 2, 0).cpu().float().numpy()
x2 = (np.clip(x2, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
x2im = Image.fromarray(x2)
print("esrgan x2 -> %s" % (x2im.size,), flush=True)
x2im.save(os.path.join(outdir, "r2_esrgan2_raw.png"))
x2im.resize((1376, 768), Image.LANCZOS).save(os.path.join(outdir, "r2_esrgan2_1376.png"))
x2im.resize((1920, 1080), Image.LANCZOS).save(os.path.join(outdir, "r2_esrgan2_1920.png"))

# 3) 现有二采产物
Image.open(ref_png).convert("RGB").save(os.path.join(outdir, "r3_latentupscale_1376.png"))

# 统一裁卡区（按一采帧实测坐标归一）+ 4x 放大
FX0, FY0, FX1, FY1 = 0.365, 0.385, 0.675, 0.615
for name in ("r1_lanczos_1376", "r1_lanczos_1920", "r2_esrgan2_raw", "r2_esrgan2_1376",
             "r2_esrgan2_1920", "r3_latentupscale_1376"):
    p = os.path.join(outdir, name + ".png")
    c = Image.open(p).convert("RGB")
    w, h = c.size
    box = (int(w * FX0), int(h * FY0), int(w * FX1), int(h * FY1))
    crop = c.crop(box)
    crop = crop.resize((crop.width * 3, crop.height * 3), Image.LANCZOS)
    crop.save(os.path.join(outdir, "crop_" + name + ".png"))
    print("crop %-26s box=%s -> %s" % (name, box, crop.size), flush=True)
print("OK")
