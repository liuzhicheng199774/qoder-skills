"""列出每个段缓存目录里各段的身份指纹（提示词哈希/承接/种子/步数/帧区间）。

用途：判断同一段（尤其 SEG-2B）在历次 roll 里到底是"文本没变、上下文变了"
还是"上下文没变、只是重掷"。零 GPU，只读磁盘上的 .pre.meta.json / .meta.json。
"""
import glob
import hashlib
import json
import os

ROOT = "/data/ComfyUI-0.38/output/minimax_seg_cache"


def load(p):
    try:
        return json.loads(open(p, encoding="utf-8").read())
    except Exception:
        return None


rows = []
for d in sorted(glob.glob(os.path.join(ROOT, "ep1_*"))):
    for kind in ("pre", ""):
        for p in sorted(glob.glob(os.path.join(d, "seg_%04d%s.meta.json" % (0, "." + kind if kind else "")))):
            pass
    for fp in sorted(glob.glob(os.path.join(d, "seg_*.json"))):
        base = os.path.basename(fp)
        if not base.endswith("meta.json"):
            continue
        idx = int(base[4:8])
        kind = "pre" if ".pre." in base else "edit"
        m = load(fp)
        if not isinstance(m, dict):
            continue
        pr = m.get("prompt") or ""
        rows.append((
            os.path.basename(d), idx, kind,
            hashlib.md5(pr.encode("utf-8")).hexdigest()[:8], len(pr),
            m.get("start"), m.get("end"),
            int(bool(m.get("continuity_from_prev", True))),
            int(bool(m.get("continuity"))),
            m.get("seed"), m.get("steps"), m.get("shift_video"),
            len(m.get("refs") or []), len(m.get("ref_audios") or []),
        ))

print("cache_dir | idx | kind | prompt_md5 | len | start-end | pin | contPlan | seed | steps | shiftV | #refs | #aud")
seen = {}
for r in rows:
    seen.setdefault((r[0], r[1]), []).append(r)
for (d, idx), rs in sorted(seen.items()):
    pre = [x for x in rs if x[2] == "pre"]
    pick = pre[0] if pre else rs[0]
    tag = "pre" if pre else "edit"
    print(" | ".join(str(x) for x in (
        d, idx, tag, pick[3], pick[4], "%s-%s" % (pick[5], pick[6]),
        pick[7], pick[8], pick[9], pick[10], pick[11], pick[12], pick[13])))
