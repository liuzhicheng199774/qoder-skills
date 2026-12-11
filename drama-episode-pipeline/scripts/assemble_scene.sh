#!/bin/bash
# 场A 拼片：四段一采/二采 mp4 按段序硬切拼成一场的连续 mp4。
# 本集 SEG-2/2B/3 全部 nocont（硬切）⇒ 不需要剪承接头 12 帧；帧数必与台账 total_frames 对账。
# 用法：bash assemble_scene.sh <输出mp4> <段mp4 1> <段mp4 2> ...
set -u
OUT=$1; shift
D=$(dirname "$OUT"); mkdir -p "$D"
# 10-27 场A 实测账：concat demuxer 会把每段音频按 AAC 帧（1024 样本 @48k = 21.3ms）补齐，
# 四段拼完视频被拖出 888 帧（各段实际 294+123+107+362=886）。所以这里必须自己算一遍输入帧数、
# 用 -frames:v 钉死输出长度，并把"输入合计 ≠ 输出"当硬闸报出来——帧账错了后面字幕窗/foley 窗全飘。
LIST=$(mktemp)
EXPECT=0
for f in "$@"; do
  [ -f "$f" ] || { echo "缺文件：$f"; exit 2; }
  echo "file '$f'" >> "$LIST"
  c=$(ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of csv=p=0 "$f")
  EXPECT=$((EXPECT + c))
  printf '  %-24s %s 帧\n' "$(basename "$f")" "$c"
done
echo "输入合计 $EXPECT 帧"
cat "$LIST"
ffmpeg -v error -f concat -safe 0 -i "$LIST" -frames:v "$EXPECT" -vsync cfr -r 24 \
  -c:v libx264 -preset medium -crf 16 -pix_fmt yuv420p \
  -c:a aac -b:a 192k -ar 48000 -ac 2 -movflags +faststart "$OUT" -y
rm -f "$LIST"
n=$(ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of csv=p=0 "$OUT")
[ "$n" = "$EXPECT" ] || { echo "闸不过：输出 $n 帧 ≠ 输入合计 $EXPECT 帧"; exit 3; }
W=$(ffprobe -v error -select_streams v:0 -show_entries stream=width -of csv=p=0 "$OUT")
H=$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$OUT")
echo "拼好 $OUT · ${W}x${H} · frames=$n · dur=$(python3 -c "print(round($n/24,2))")s · md5=$(md5sum "$OUT" | cut -c1-16)"
