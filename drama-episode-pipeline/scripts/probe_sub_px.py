# -*- coding: utf-8 -*-
# 像素闸：逐帧数底部字幕区白色像素，找两句字幕"实际出现/消失"的帧号，
# 对账 s5.ass 窗（S1 7.675-9.775 => 帧 184.2-234.6；S2 10.675-13.125 => 帧 256.2-315）
import numpy as np, subprocess
SR = 32000
F = '/data/build/ep1_final/ep1_final_1080_v5.mp4'
# 取 6.5-14.5s 的底部条带（y 800-960, x 300-1620），24fps 全帧
p = subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-i',F,
                    '-vf','select=between(t\\,6.5\\,14.5),crop=1320:160:300:800','-vsync','0','-pix_fmt','gray','-f','rawvideo','-'],
                   capture_output=True, check=True)
h, w = 160, 1320
a = np.frombuffer(p.stdout, np.uint8).reshape(-1, h, w)
print('frames=%d (6.5s起, 24fps)' % len(a))
# 白字判定：条带内 >200 灰阶像素数（暗背景上的字幕会显著抬计数）
cnt = (a > 200).reshape(len(a), -1).sum(1)
base = np.median(cnt)
th = base + max(30, 0.15 * cnt.max())
on = cnt > th
# 找连续段
segs = []
i = 0
while i < len(on):
    if on[i]:
        j = i
        while j + 1 < len(on) and on[j+1]:
            j += 1
        segs.append((i, j))
        i = j + 1
    else:
        i += 1
for s, e in segs:
    if (e - s + 1) < 6:
        continue
    print('白字帧 %d-%d => t=%.3f-%.3f s (全局帧 %d-%d)'
          % (s, e, 6.5 + s/24.0, 6.5 + (e+1)/24.0, int((6.5+s/24.0)*24), int((6.5+(e+1)/24.0)*24)))
print('阈值=%.0f 基线=%.0f 峰值=%d' % (th, base, cnt.max()))
