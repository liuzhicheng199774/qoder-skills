"""二采提交前的零-GPU 预检：用插件自己的 first_pass_cache_fingerprint 算一遍，
看二采载荷会不会命中一采留下的段缓存（.pre.av.pt），逐段报 HIT / MISS 与差异键。

用法：python3 preflight_refine_cache.py <工作流.json> <缓存目录名(不含 _<节点id>)>
只读，不占 GPU，不写任何东西。
"""
import importlib.util
import json
import sys
import types

sys.path.insert(0, "/data/ComfyUI-0.38")            # folder_paths 等
PKG = "/data/ComfyUI-0.38/custom_nodes/h3_director"
CACHE_ROOT = "/data/ComfyUI-0.38/output/minimax_seg_cache"

# 宿主 python 的 comfy_aimdo 是命名空间包（没有 .storage 子模块），而 comfy.storage 无条件 import 它。
# 预检只用到 plan / 指纹两块纯逻辑，不需要真存储后端 ⇒ 塞一个空模块把导入链打通。
def _stub_getattr(name):
    # torch / inspect 会对 __file__ __loader__ 一类的 dunder 取值，返回假类会把它们带崩
    if name.startswith("__") and name.endswith("__"):
        raise AttributeError(name)
    return type(name, (), {})


class _AimdoFinder:
    """宿主 python 的 comfy_aimdo 缺 storage / host_buffer 等子模块（运行态在另一套环境里）。
    预检只用 plan + 指纹两块纯逻辑，comfy 的导入链在这里是纯负担 ⇒ 凡是 comfy_aimdo.* 一律给空壳。"""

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

# 绕开插件 __init__（那会去注册节点、拉 comfy），只把 director 子包当包加载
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

wf_path, cache_name = sys.argv[1], sys.argv[2]
wf = json.load(open(wf_path, encoding="utf-8"))
node = next(n for n in wf["nodes"] if n["type"] == "MiniMaxH3Director")
w = node["widgets_values"]
timeline = w[11]
print("节点 id=%s · 载荷=%s · 缓存目录=%s_%s" % (node["id"], wf_path, cache_name, node["id"]))

# widgets_values 顺序（27 项）：0 task 1 global_prompt 2 标签 3 cfg 4 seed 5 control 6 fps
# 7 width 8 height 9 ref_max 10 长边 11 timeline 12 标签 13 steps 14 sampler 15 scheduler
# 16 shift_video 17 shift_audio ... 25 cache_name
tl = json.loads(timeline)
total = sum(int(s.get("frameCount") or s.get("frames") or 0) for s in tl.get("segments") or [])
p = plan_mod.build_director_plan(
    timeline,
    global_task_type=w[0],
    global_prompt=w[1],
    total_frames=total,
    frame_rate=float(w[6]),
    width=int(w[7]),
    height=int(w[8]),
    ref_max_size=int(w[9]),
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

print("plan: %d 段 · continuity %s/%s · %dx%d@%s · steps %s shift %s/%s seed %s · 合计 %d 帧" % (
    len(p.segments), p.continuity_enabled, p.continuity_overlap_frames,
    p.width, p.height, p.frame_rate, p.sample_steps, p.sample_shift_video,
    p.sample_shift_audio, p.sample_seed, total))

miss = 0
for seg in p.segments:
    exp = seg_cache.first_pass_cache_fingerprint(seg, p)
    meta_p = "%s/%s_%s/seg_%04d.pre.meta.json" % (CACHE_ROOT, cache_name, node["id"], seg.index)
    lat_p = meta_p.replace(".meta.json", ".av.pt")
    try:
        stored = json.load(open(meta_p, encoding="utf-8"))
    except FileNotFoundError:
        # 10-30 补：只报"无缓存"会把两种完全不同的病混成一条——
        #   ① 载荷身份键本来就对不上（改过词/换过承接）⇒ 晋升了也白晋升；
        #   ② 一采那跑落的是 final 侧（seg_XXXX.meta.json，无 .pre）⇒ 身份其实一致，
        #      只差一个文件名，走 promote_first_pass_cache.py 硬链接晋升即可（零 GPU）。
        # final 侧那份是 segment_cache_fingerprint（多带 refine 键、没有 seed/steps 那组采样键），
        # 所以只比两者共同的身份键，别把采样键算进 diff。
        final_p = meta_p.replace(".pre.meta.json", ".meta.json")
        try:
            fin = json.load(open(final_p, encoding="utf-8"))
        except FileNotFoundError:
            print("  段 %d (start %s, %s帧)  MISS-无缓存  %s（final 侧也没有 ⇒ 这一跑压根没落盘）"
                  % (seg.index, seg.start_frame, seg.frame_count, meta_p.split("/")[-1]))
            miss += 1
            continue
        shared = [k for k in exp if k in fin]
        diff = [k for k in set(shared) if fin.get(k) != exp.get(k)]
        if diff:
            miss += 1
            brief = ["%s: 一采=%s… / 载荷=%s…" % (k, json.dumps(fin.get(k), ensure_ascii=False)[:40],
                                                  json.dumps(exp.get(k), ensure_ascii=False)[:40])
                     for k in sorted(diff)]
            print("  段 %d (start %s, %s帧)  MISS-身份不符(无 .pre 且 final 侧键也不等)  %s"
                  % (seg.index, seg.start_frame, seg.frame_count, "; ".join(brief)))
        else:
            miss += 1
            print("  段 %d (start %s, %s帧)  MISS-无 .pre，但 final 侧 %d 个身份键逐键相等"
                  " ⇒ 走 promote_first_pass_cache.py %s %s %d 晋升（零 GPU，硬链接）后即可 HIT"
                  % (seg.index, seg.start_frame, seg.frame_count, len(shared),
                     wf_path, cache_name, seg.index))
        continue
    diff = [k for k in set(list(stored) + list(exp)) if stored.get(k) != exp.get(k)]
    if not diff and __import__("os").path.isfile(lat_p):
        print("  段 %d (start %s, %s帧)  HIT ✓ 复用一采 first-pass" % (seg.index, seg.start_frame, seg.frame_count))
    else:
        miss += 1
        brief = []
        for k in sorted(diff):
            a = json.dumps(stored.get(k), ensure_ascii=False)
            b = json.dumps(exp.get(k), ensure_ascii=False)
            brief.append("%s: 缓存=%s… / 载荷=%s…" % (k, a[:40], b[:40]))
        print("  段 %d (start %s, %s帧)  MISS  latent=%s  差异: %s" % (
            seg.index, seg.start_frame, seg.frame_count,
            __import__("os").path.isfile(lat_p), "; ".join(brief) or "无"))
print("=> 需重采 first pass 的段数：%d / %d" % (miss, len(p.segments)))
