# 把导演台的段缓存 (output/minimax_seg_cache/<cache_name>_<节点id>/seg_XXXX*.pt) 直接拼成一条 mp4。
# 用法: assemble_seg_cache.py <seg_cache_dir> <out.mp4> [fps=24] [--trim-head=12]
#   --trim-head=N：承接段（handoff.json 里 trim_frames>0 的那些）开头 N 帧是"与上一段末帧的溶解"，
#                  拼成片时按像素实测要剪掉（10-23 boundary_probe.py 量到 12 帧，不是早先估的 4 帧）。
#                  不给这个参数＝不剪，保持旧行为，用于验片看原始导出。视频与音频同剪，段内不失步。
# 为什么要它：10-22 那次 8 步一采，5 段 1113 帧全部采样完成（38 分钟 GPU），
# 最后一步 SaveVideo 因为提交体缺 format 报了 TypeError —— 整单标 error，但段缓存是好的。
# 重跑等于把 38 分钟再烧一遍（插件只在 confirm_first+refine 或 face_refine 时才复用缓存，
# executor_core.py:635-640），所以先从缓存拼片，把已经花掉的 GPU 变成能看的东西。
# 注意：视频包和音频包必须按 dts 交错 mux；先把 1113 帧全 mux 完再补音频，mp4 封装会
# 在收尾时抛 "Cannot rebase to zero time"（音频时间轴要从 0 写，但容器已经推进到 46s）。
import hashlib
import os
import sys

import av
import numpy as np
import torch

_pos = [a for a in sys.argv[1:] if not a.startswith("--")]
_trim_arg = [a for a in sys.argv[1:] if a.startswith("--trim-head=")]
TRIM_HEAD = int(_trim_arg[0].split("=")[1]) if _trim_arg else 0
src_dir, out_path = _pos[0], _pos[1]
fps = float(_pos[2]) if len(_pos) > 2 else 24.0

try:
    from comfy.nested_tensor import NestedTensor
    torch.serialization.add_safe_globals([NestedTensor])
except Exception as e:
    print("（NestedTensor 白名单没加上，交给 weights_only=False：%s）" % str(e)[:60])


def load(p):
    try:
        return torch.load(p, map_location="cpu", weights_only=True)
    except Exception:
        return torch.load(p, map_location="cpu", weights_only=False)


def to_u8(obj):
    """段缓存里的帧 → uint8 [F,H,W,3]"""
    t = obj
    if isinstance(t, dict):
        t = t.get("frames", t)
    if hasattr(t, "tensors"):                      # NestedTensor
        t = torch.cat([x for x in t.tensors()], 0)
    while t.ndim == 5:
        t = t.squeeze(0)
    if t.ndim == 4 and int(t.shape[0]) in (3, 4):  # [C,H,W] → [H,W,C]
        t = t.permute(1, 2, 3, 0)
    t = t[..., :3].float()
    m = float(t.max())
    # 段缓存是 uint8 0..255：只有真的归一化过（max<=1.5）才乘回 255。
    # 这里曾经先除 255 再直接 to(uint8)，1113 帧全被压成 0，拼出来的 mp4 是全黑片。
    if m <= 1.5:
        t = t * 255.0
    elif m > 255.5:
        t = t * (255.0 / m)
    return t.clamp(0, 255).to(torch.uint8).contiguous()


seg_ids = []
i = 0
while os.path.exists(os.path.join(src_dir, "seg_%04d.pt" % i)):
    seg_ids.append(i)
    i += 1
if not seg_ids:
    sys.exit("目录里没有 seg_0000.pt：%s" % src_dir)

import json

# 哪些段是"承接段"：handoff.json 的 trim_frames>0 就是 pin 了上一段末帧 ⇒ 段头有溶解要剪
DROP = {}
for n in seg_ids:
    hp = os.path.join(src_dir, "seg_%04d.handoff.json" % n)
    tf = 0
    if os.path.exists(hp):
        try:
            tf = int(json.load(open(hp)).get("trim_frames", 0))
        except Exception as e:
            print("（seg_%04d.handoff.json 读不动，按不剪处理：%s）" % (n, str(e)[:60]))
    DROP[n] = TRIM_HEAD if tf > 0 else 0
if TRIM_HEAD:
    print("剪头：", ", ".join("seg_%04d%s" % (n, "−%d" % DROP[n] if DROP[n] else "不剪") for n in seg_ids))

# —— 先把音频整条备好（同时拿到 sr/声道/时长，视频那边才知道要写多长）——
chunks, sr = [], None
for n in seg_ids:
    a = load(os.path.join(src_dir, "seg_%04d.audio.pt" % n))
    wf = a["waveform"]
    while wf.dim() > 2:
        wf = wf[0]
    if int(wf.shape[1]) in (1, 2) and int(wf.shape[0]) not in (1, 2):
        wf = wf.T
    sr = int(a["sample_rate"]) if sr is None else sr
    one = wf.float().clamp(-1, 1).T.numpy()                    # [T,C]
    if DROP[n]:
        one = one[int(round(DROP[n] / fps * sr)):]             # 与视频同剪段头溶解，段内不失步
    chunks.append(one)
audio = np.concatenate(chunks, 0)
if audio.shape[1] == 1:
    audio = np.repeat(audio, 2, axis=1)
pcm = (audio * 32767.0).astype("<i2")

# —— 容器与两条流 ——
def seg_frames(n):
    f = to_u8(load(os.path.join(src_dir, "seg_%04d.pt" % n)))
    return f[DROP[n]:] if DROP[n] else f


first = seg_frames(seg_ids[0])
H, W = int(first.shape[1]), int(first.shape[2])
container = av.open(out_path, "w")
vs = container.add_stream("libx264", rate=round(fps))
vs.width, vs.height, vs.pix_fmt = W, H, "yuv420p"
vs.options = {"crf": "20", "preset": "veryfast"}
asx = container.add_stream("aac", rate=sr)
asx.layout, asx.format = "stereo", "fltp"      # PyAV 17：channels 由 layout 推，不能直接写
rs = av.AudioResampler(format="fltp", layout="stereo", rate=sr)


def secs(p):
    return float(p.dts or 0) * float(p.time_base)


# 音频先编成包排队，等视频推进到相应时间再交错写出去
apkt = []
step = sr // 10
for k in range(0, len(pcm), step):
    blk = np.ascontiguousarray(pcm[k:k + step].reshape(1, -1))   # s16 是 packed：[1, n*ch] 交织
    fr = av.AudioFrame.from_ndarray(blk, format="s16", layout="stereo")
    fr.sample_rate = sr
    for nf in rs.resample(fr):
        for p in asx.encode(nf):
            apkt.append(p)
for nf in rs.resample(None):
    for p in asx.encode(nf):
        apkt.append(p)
for p in asx.encode():
    apkt.append(p)
apkt.sort(key=secs)
ai = 0


def flush_audio(upto):
    global ai
    while ai < len(apkt) and secs(apkt[ai]) <= upto:
        container.mux(apkt[ai])
        ai += 1


total = 0
for n in seg_ids:
    f = first if n == seg_ids[0] else seg_frames(n)
    F = int(f.shape[0])
    print("seg_%04d %dx%d %d 帧%s" % (n, W, H, F, "（已剪段头 %d 帧溶解）" % DROP[n] if DROP[n] else ""))
    for k in range(F):
        frame = av.VideoFrame.from_ndarray(f[k].numpy(), format="rgb24")
        for p in vs.encode(frame):
            container.mux(p)
            flush_audio(secs(p) + 1.0 / fps)
    total += F
for p in vs.encode():
    container.mux(p)
    flush_audio(secs(p) + 1.0 / fps)
flush_audio(1e9)
container.close()

h = hashlib.md5(open(out_path, "rb").read()).hexdigest()
print("OK %s · %d 帧 · %.2fs @%gfps · 音频 %.2fs/%dHz/2ch · %d B · md5 %s" % (
    out_path, total, total / fps, fps, len(pcm) / sr, sr, os.path.getsize(out_path), h))
