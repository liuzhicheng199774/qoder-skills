#!/bin/bash
# 拼片（帧精确锁版 · 10-27 定版）：视频走 concat demuxer + -c:v copy（包级拼接，帧序与帧数天然精确，
# 且不再多压一代），音频走 concat filter 单独合成（同参数 48k 双声道，样本数=Σround(n/24*48000)），最后 -c copy 合流。
# 实测账（为什么不用别的两条路）：
#   · concat demuxer + 重编 + -vsync cfr：段接缝处复制 1 帧（场A v3 四段全 +1）
#   · concat filter 同时接视频+音频：接缝首帧被复制（场A v4/v5 的 417==418），且音频被削短 53ms
#   · 视频 copy + 音频单独合：probe_cut_positions.py 实测 886 帧四段落点与台账逐帧对齐，帧差 0.0
# 用法：bash assemble_lock.sh <输出mp4> <段mp4 ...>
set -u
OUT=$1; shift
D=$(dirname "$OUT"); mkdir -p "$D"
TMP=$(mktemp -d /tmp/lock.XXXX)
CHAIN=""
LIST="$TMP/list.txt"; : > "$LIST"
EXPECT=0; i=0; ARGS=(); PADS=""
for f in "$@"; do
  [ -f "$f" ] || { echo "缺文件：$f"; exit 2; }
  c=$(ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of csv=p=0 "$f")
  sr=$(ffprobe -v error -select_streams a:0 -show_entries stream=sample_rate -of csv=p=0 "$f")
  ch=$(ffprobe -v error -select_streams a:0 -show_entries stream=channels -of csv=p=0 "$f")
  wh=$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "$f")
  [ "$i" = "0" ] && SR0="$sr"
  # 闸1 音频规格：允许 H3 原生 32kHz 或已归一的 48kHz，但**全批必须同一率**（输出侧统一重编到 48k）
  case "$sr" in 32000|48000) ;; *) echo "闸不过：$f 音频 ${sr}Hz ∉ {32000,48000}"; exit 3 ;; esac
  [ "$sr" = "$SR0" ] || { echo "闸不过：$f 音频 ${sr}Hz ≠ 首路 ${SR0}Hz（混率会让 concat filter 静默重采样错位）"; exit 3; }
  [ "$ch" = "2" ] || { echo "闸不过：$f 声道 $ch ≠ 2"; exit 3; }
  [ "$i" = "0" ] && WH0="$wh"
  [ "$wh" = "$WH0" ] || { echo "闸不过：$f 画幅 $wh ≠ 首路 $WH0"; exit 3; }
  echo "file '$f'" >> "$LIST"
  EXPECT=$((EXPECT + c)); ARGS+=(-i "$f")
  # 输入音轨落盘是 AAC（包按 1024 样本进位，每路最多比视频长 21ms）⇒ 解码后按本段帧数再精确 atrim 一次
  dur=$(python3 -c "print(f'{$c/24:.6f}')")
  PADS+="[$i:a]atrim=0:$dur,asetpts=N/SR/TB[ba$i];"
  CHAIN+="[ba$i]"
  printf '  %-26s %s 帧\n' "$(basename "$f")" "$c"
  i=$((i+1))
done
N=$i
echo "输入合计 $EXPECT 帧 · $N 路 · 画幅 $WH0"
# 1) 视频：包级 copy（无音频）
ffmpeg -v error -y -f concat -safe 0 -i "$LIST" -an -c:v copy "$TMP/v.mp4" || exit 4
n=$(ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of csv=p=0 "$TMP/v.mp4")
[ "$n" = "$EXPECT" ] || { echo "闸不过：视频 copy 后 $n 帧 ≠ $EXPECT"; exit 5; }
# 2) 音频：concat filter 单独合（帧数不参与，绝不可能复制视频帧）
ffmpeg -v error -y "${ARGS[@]}" -filter_complex "${PADS}${CHAIN}concat=n=${N}:v=0:a=1[a]" -map "[a]" \
  -c:a aac -b:a 192k -ar 48000 -ac 2 "$TMP/a.m4a" || exit 6
ad=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$TMP/a.m4a")
want=$(python3 -c "print($EXPECT/24.0)")
d=$(python3 -c "print(abs($ad-$want))")
echo "  音频 ${ad}s / 目标 ${want}s 差 $(python3 -c "print(f'{$d*1000:.1f}')")ms"
python3 -c "import sys;sys.exit(0 if $d<0.06 else 1)" || { echo "闸不过：音频与视频时长差 >60ms"; exit 7; }
# 3) 合流
ffmpeg -v error -y -i "$TMP/v.mp4" -i "$TMP/a.m4a" -map 0:v -map 1:a -c copy -movflags +faststart "$OUT" || exit 8
rm -rf "$TMP"
m=$(ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of csv=p=0 "$OUT")
[ "$m" = "$EXPECT" ] || { echo "闸不过：合流后 $m 帧 ≠ $EXPECT"; exit 9; }
W=$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "$OUT")
A=$(ffprobe -v error -select_streams a:0 -show_entries stream=duration -of csv=p=0 "$OUT")
echo "拼好 $OUT · ${W} · frames=$m · 音频=${A}s · md5=$(md5sum "$OUT" | cut -c1-16)"
