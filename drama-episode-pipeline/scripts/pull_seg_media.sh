#!/bin/bash
# UI-R5 拉片器的远端半边：给一个 KS 上的段 mp4，就地打印字节数与时长，并抽 10%/50%/90% 三帧缩略。
# 为什么要远端脚本：本机没 ffmpeg（项目环境账），而这些循环+awk 从 Git Bash 穿过 ssh 双引号会被打散
# （10-27 实测坑），落成文件再跑最稳。用法：pull_seg_media.sh /data/.../minimax_seg_export/<dir>/<seg>.mp4
# 输出：BYTES <int> / DUR <sec> / T <jpg 路径>（三行），缩略落在同目录 _thumb_<stem>_<i>.jpg，由拉片器 scp 后清。
set -e
R="$1"
[ -f "$R" ] || { echo MISSING; exit 0; }
D=$(dirname "$R"); S=$(basename "$R" .mp4)
echo "BYTES $(stat -c %s "$R")"
T=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$R" 2>/dev/null || echo 0)
echo "DUR $T"
for spec in "0.1 0" "0.5 1" "0.9 2"; do
  P=${spec% *}; I=${spec#* }
  SS=$(awk -v t="$T" -v p="$P" 'BEGIN{printf "%.3f", t*p}')
  ffmpeg -v error -y -ss "$SS" -i "$R" -frames:v 1 -vf scale=480:-2 "$D/_thumb_${S}_$I.jpg"
  echo "T $D/_thumb_${S}_$I.jpg"
done
