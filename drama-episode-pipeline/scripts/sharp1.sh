#!/bin/bash
# 单文件锐度尺子（与 qcb.sh 里那段逐帧拉普拉斯方差完全同一实现，只是不跑 ASR、不出 sheet）。
# 用途：跨批次/跨分辨率对比"同一把尺子"的读数，例如 EP1 的 mode=upscale refined 与 EP2 的
#       mode=latent_upscale refined 谁更锐。用法：bash sharp1.sh <mp4> [<mp4> ...]
set -u
for mp4 in "$@"; do
  [ -f "$mp4" ] || { echo "MISS $mp4"; continue; }
  W=$(ffprobe -v error -select_streams v:0 -show_entries stream=width -of csv=p=0 "$mp4")
  H=$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$mp4")
  printf '%-70s %sx%s ' "$(basename "$mp4")" "$W" "$H"
  ffmpeg -v error -i "$mp4" -f rawvideo -pix_fmt gray - 2>/dev/null | W=$W H=$H python3 -c "
import sys, os, numpy as np
w,h=int(os.environ['W']),int(os.environ['H'])
raw=sys.stdin.buffer.read()
f=np.frombuffer(raw,dtype=np.uint8).reshape(-1,h,w).astype(np.float32)
s=(f[:,0:h-2,0:w-2]+f[:,0:h-2,2:w]+f[:,2:h,0:w-2]+f[:,2:h,2:w]
   -2*f[:,0:h-2,1:w-1]-2*f[:,1:h-1,0:w-2]-2*f[:,1:h-1,2:w]-2*f[:,2:h,1:w-1]
   +4*f[:,1:h-1,1:w-1])
a=np.array([float(x.var()) for x in s])
print('median=%.1f p12=%.1f p88=%.1f max=%.1f' % (np.median(a),np.percentile(a,12.5),np.percentile(a,87.5),a.max()))
"
done
