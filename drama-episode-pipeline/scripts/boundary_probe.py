#!/usr/bin/env python3
# 承接边界探针（零 GPU）：量同一 roll 段缓存里相邻两段，回答最终剪辑层要剪几帧的问题。
# 已知事实：开了 continuity 的承接段导出帧数 = 计划帧数 + 12；肉眼只看得到 3–4 帧上一镜残影。
# 那么另外 8 帧在头还是尾？这个脚本按像素给答案，不靠猜。
#
# 用法: boundary_probe.py <cache 目录> <前段 index> <后段 index> [head_n=16] [tail_n=40]
# 例:   boundary_probe.py /data/ComfyUI-0.38/output/minimax_seg_cache/ep1_seg2B-3-4-5_8p7step_c22_r11_12 2 3
#
# 自证解码正确（先证明探针可用，再用它下结论）：
#   1) 打印两段的整段均值亮度，必须与 probe_frames.py 的读数一致（r11：seg4=35.5 / seg5=45.9）；
#   2) 打印后段第 0 帧与本地已导出的 f0000.png 的同坐标块均值（这里只打印数值，人工对一眼）。
import sys
import torch
import numpy as np


def load(pt):
    t = torch.load(pt, map_location="cpu")
    if isinstance(t, dict):
        for k in ("frames", "video", "pixels"):
            if k in t:
                t = t[k]
                break
    if t.dtype != torch.uint8:
        t = (t.clamp(-1, 1) * 0.5 * 255 + 127.5).clamp(0, 255).to(torch.uint8)
    a = t.numpy()
    if a.ndim == 5:
        a = a[0]
    return a  # 留 uint8：整段转 int16 会一份 900MB，两段一起就 1.8GB，取帧时再逐帧升位宽


def diff(x, y):
    return float(np.abs(x.astype(np.int16) - y.astype(np.int16)).mean())


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(2)
    cache, ia, ib = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    head_n = int(sys.argv[4]) if len(sys.argv) > 4 else 16
    tail_n = int(sys.argv[5]) if len(sys.argv) > 5 else 40
    A = load(f"{cache}/seg_{ia:04d}.pt")
    B = load(f"{cache}/seg_{ib:04d}.pt")
    print(f"前段 index={ia} 帧数={A.shape[0]} 整段均值={A.mean():.1f}")
    print(f"后段 index={ib} 帧数={B.shape[0]} 整段均值={B.mean():.1f}")
    fa = A.shape[0]

    # 后段头部每一帧，去前段尾部 tail_n 帧里找最像的那一帧（差值越小越像）
    print(f"\n=== 后段头 {head_n} 帧 ↔ 前段尾 {tail_n} 帧：最近邻匹配 ===")
    print("后段帧  最像的前段帧(相对前段末帧的偏移)  平均绝对差   与前段最后一帧的差")
    for i in range(min(head_n, B.shape[0])):
        diffs = [diff(B[i], A[fa - tail_n + j]) for j in range(tail_n)]
        best = int(np.argmin(diffs))
        last = diff(B[i], A[fa - 1])
        off = best - (tail_n - 1)  # 0 = 就是前段最后一帧
        print(f"  {i:>3}      {fa - tail_n + best:>4}  (相对末帧 {off:>4})        {diffs[best]:>6.2f}         {last:>6.2f}")

    # 后段自身相邻帧差：什么时候画面从"上一镜"切回"本段"，这里会出现一个峰
    print("\n=== 后段自身相邻帧差（前 20 帧）===")
    d = [diff(B[k + 1], B[k]) for k in range(min(20, B.shape[0] - 1))]
    print("  " + "  ".join(f"{k}:{v:.2f}" for k, v in enumerate(d)))
    peak = int(np.argmax(d))
    print(f"  最大跳变在第 {peak}→{peak + 1} 帧，差 {d[peak]:.2f}")

    # 前段自身尾部相邻帧差（对比基准：段内正常运动量级）
    print("\n=== 前段尾部相邻帧差（末 20 帧）===")
    d2 = [diff(A[fa - 20 + k + 1], A[fa - 20 + k]) for k in range(19)]
    print("  " + "  ".join(f"{v:.2f}" for v in d2))
    print(f"  前段尾部典型帧差中位数 {np.median(d2):.2f}")


main()
