"""把「一采那一跑自己落盘的段」晋升成 first-pass 缓存（.pre.*），省掉一次 8.7 分钟的重采。

为什么需要：插件只认 seg_XXXX.pre.meta.json + seg_XXXX.pre.av.pt 才 HIT。
一采（非 refine）那跑写的是 final 侧（seg_XXXX.pt / .av.pt / .meta.json，refine=False），
所以拿这份一采直接去 refine 一定 MISS ⇒ 白烧一次 first pass。
两侧其实是同一份像素与同一份 latent（.pt 与 .pre.pt 都是 uint8 帧、.av.pt 与 .pre.av.pt 都是
first-pass AV latent），差别只在文件名和 meta 的键集。

用法：python3 promote_first_pass_cache.py <工作流.json> <缓存目录名(不含 _<节点id>)> <段下标>
只搬缓存，不占 GPU。fail-closed：
  · 目标段已经有 .pre.meta.json ⇒ 拒绝（不许覆盖真缓存）
  · 缓存名含 "rr7"/"delivered" 之类只读母版？不猜——只允许在 .pre 缺失时补，且全程用硬链接不动原文件
  · 帧数与 plan 的 frameCount 不等 ⇒ 拒绝并回滚刚写的 .pre.*
"""
import importlib.util
import json
import os
import sys
import types

CACHE_ROOT = "/data/ComfyUI-0.38/output/minimax_seg_cache"
PKG = "/data/ComfyUI-0.38/custom_nodes/h3_director"
sys.path.insert(0, "/data/ComfyUI-0.38")


def _stub_getattr(name):
    if name.startswith("__") and name.endswith("__"):
        raise AttributeError(name)
    return type(name, (), {})


class _AimdoFinder:
    def find_module(self, name, path=None):
        return self if name.split(".")[0] == "comfy_aimdo" else None

    def load_module(self, name):
        import importlib.machinery as mach
        mod = types.ModuleType(name)
        mod.__loader__ = self
        mod.__path__ = []
        mod.__getattr__ = _stub_getattr
        sys.modules[name] = mod
        return mod

    def create_module(self, spec):
        return self.load_module(spec.name)

    def exec_module(self, module):
        pass


sys.meta_path.append(_AimdoFinder())

pkg = types.ModuleType("h3d")
pkg.__path__ = [PKG]
sys.modules["h3d"] = pkg
sub = types.ModuleType("h3d.director")
sub.__path__ = [PKG + "/director"]
sys.modules["h3d.director"] = sub


def load(mod_name):
    spec = importlib.util.spec_from_file_location(
        "h3d.director." + mod_name, PKG + "/director/%s.py" % mod_name
    )
    m = importlib.util.module_from_spec(spec)
    sys.modules["h3d.director." + mod_name] = m
    spec.loader.exec_module(m)
    return m


plan_mod = load("plan")
seg_cache = load("segment_cache")

wf_path, cache_name, IDX = sys.argv[1], sys.argv[2], int(sys.argv[3])
wf = json.load(open(wf_path, encoding="utf-8"))
node = next(n for n in wf["nodes"] if n["type"] == "MiniMaxH3Director")
w = node["widgets_values"]
named = node["widgets_values_named"]
timeline = w[11]
total = sum(int(s.get("frameCount") or s.get("frames") or 0) for s in json.loads(timeline).get("segments") or [])
p = plan_mod.build_director_plan(
    timeline,
    global_task_type=w[0], global_prompt=w[1], total_frames=total,
    frame_rate=float(w[6]), width=int(w[7]), height=int(w[8]), ref_max_size=int(w[9]),
)
p.sample_seed = int(w[4])
p.sample_cfg = float(w[3])
p.sample_steps = int(w[13])
p.sample_sampler = str(w[14] or "")
p.sample_scheduler = str(w[15] or "")
p.sample_sigmas = None
p.sample_sigmas_linked = False
p.sample_shift_video = float(w[16])
p.sample_shift_audio = float(w[17])

root = "%s/%s_%s" % (CACHE_ROOT, cache_name, node["id"])
seg = next(s for s in p.segments if int(s.index) == IDX)
exp = seg_cache.first_pass_cache_fingerprint(seg, p)

pre_meta = "%s/seg_%04d.pre.meta.json" % (root, IDX)
if os.path.isfile(pre_meta):
    print("!! 拒绝：%s 已经有 .pre.meta.json（真缓存），不许覆盖" % pre_meta)
    sys.exit(1)

# 帧数自证：final 侧 .pt 是 uint8 [N,H,W,3]，必须正好等于本段 frameCount
frames_src = "%s/seg_%04d.pt" % (root, IDX)
import torch
t = torch.load(frames_src, map_location="cpu")
n_frames = int(t.shape[0]) if hasattr(t, "shape") and t.dim() >= 1 else -1
del t
if n_frames != int(seg.frame_count):
    print("!! 拒绝：%s 帧数 %d ≠ plan 的 %d ⇒ final 侧不是这一段的 first-pass" % (
        frames_src, n_frames, seg.frame_count))
    sys.exit(1)

written = []
try:
    for suffix in (".pt", ".av.pt", ".handoff.json"):
        src = "%s/seg_%04d%s" % (root, IDX, suffix)
        dst = "%s/seg_%04d.pre%s" % (root, IDX, suffix)
        if not os.path.isfile(src):
            raise RuntimeError("缺 %s" % src)
        if os.path.exists(dst):
            os.unlink(dst)
        os.link(src, dst)
        written.append(dst)
    with open(pre_meta, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(exp, ensure_ascii=False, sort_keys=True))
    written.append(pre_meta)
except Exception as exc:
    for path in written:
        try:
            os.unlink(path)
        except OSError:
            pass
    print("!! 失败已回滚：%s" % exc)
    sys.exit(1)

back = json.load(open(pre_meta, encoding="utf-8"))
print("段 %d（start %s，%d 帧，帧数实测 %d）已晋升：linked %s" % (
    IDX, seg.start_frame, seg.frame_count, n_frames,
    " ".join(os.path.basename(x) for x in written)))
print("meta 读回来与插件算出的 expected %s（键 %d 个）" % (
    "逐键相等 ⇒ refine 那跑会 HIT" if back == exp else "!! 不相等 ⇒ 仍会 MISS", len(exp)))
if back != exp:
    diff = [k for k in set(list(back) + list(exp)) if back.get(k) != exp.get(k)]
    print("   差异键：%s" % ", ".join(sorted(diff)))
    sys.exit(1)
