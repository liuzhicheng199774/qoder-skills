#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""收录账：源=《数字一鸣》shots/sr_route_compare.py（10-27 夜 EP2 场A 实测可用后收编为通用工具；通用只此一份，剧里留实例）。
两条 1080 交付路线的同帧对照：
A) 一采帧 --RealESRGAN x2--> lanczos 1920x1080
B) 二采(latent_upscale)帧 --RealESRGAN x2--> lanczos 1920x1080
再按归一坐标裁同一区域 3x，供肉眼比细节。
用法: /data/venv038/bin/python sr_route_compare.py <pre_png> <ref_png> <outdir> [fx0 fy0 fx1 fy1]
"""
import os
import sys

import numpy as np
import torch
from PIL import Image
from spandrel import ModelLoader

pre_png, ref_png, outdir = sys.argv[1], sys.argv[2], sys.argv[3]
box = [float(x) for x in sys.argv[4:8]] or [0.30, 0.15, 0.70, 0.60]
os.makedirs(outdir, exist_ok=True)
CKPT = "/model/ComfyUI/models/upscale_models/RealESRGAN_x2plus.pth"

_sd = torch.load(CKPT, map_location="cpu")
for _k in ("params_ema", "params", "state_dict"):
    if isinstance(_sd, dict) and _k in _sd:
        _sd = _sd[_k]
        break
model = ModelLoader().load_from_state_dict(_sd).eval().to("cuda")


def esrgan2(im):
    a = np.asarray(im).astype(np.float32) / 255.0
    t = torch.from_numpy(a).permute(2, 0, 1).unsqueeze(0).cuda()
    with torch.no_grad():
        o = model(t)
    x = o.squeeze(0).permute(1, 2, 0).cpu().float().numpy()
    return Image.fromarray((np.clip(x, 0, 1) * 255.0 + 0.5).astype(np.uint8))


for tag, src in (("A_from_pre", pre_png), ("B_from_refined", ref_png)):
    im = Image.open(src).convert("RGB")
    up = esrgan2(im)
    fin = up.resize((1920, 1080), Image.LANCZOS)
    fin.save(os.path.join(outdir, "%s_1080.png" % tag))
    w, h = fin.size
    c = fin.crop((int(w * box[0]), int(h * box[1]), int(w * box[2]), int(h * box[3])))
    c.save(os.path.join(outdir, "%s_crop.png" % tag))
    print("%s src=%s -> %s crop=%s" % (tag, im.size, fin.size, c.size), flush=True)
print("OK")
