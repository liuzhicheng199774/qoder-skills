#!/bin/bash
# v5 终版链：base(剪镜2穿帮手[7.125,8.0)+插卡) -> 对白轨同点裁 -> 图层+无底框字幕 -> 预混 -> 暗黑配乐混音 -> 终 mux
# 时间账：删板帧[171,192)=21帧/0.875s；卡点 19.75->18.875；总长 1260->1239帧/51.625s
set -e
mkdir -p /data/build/ep1_final /tmp/comp/final5
echo "[1/6] base_final_v5"
ffmpeg -hide_banner -loglevel error -y -framerate 24 -i /data/build/ep1_sr/out/%04d.png \
 -loop 1 -r 24 -t 1.5 -i /tmp/comp/cards/u12_screen.png \
 -loop 1 -r 24 -t 3.0 -i /tmp/comp/cards/u12_title.png \
 -filter_complex "[1:v]scale=1920:1080,fade=t=in:st=0:d=0.167,fade=t=out:st=1.333:d=0.167[c1];[2:v]scale=1920:1080,fade=t=in:st=0:d=0.25,fade=t=out:st=2.75:d=0.25[c2];[0:v]trim=0:7.125,setpts=PTS-STARTPTS[p1];[0:v]trim=8.0:19.75,setpts=PTS-STARTPTS[p2];[0:v]trim=start=19.75,setpts=PTS-STARTPTS[p3];[p1][p2][c1][c2][p3]concat=n=5:v=1:a=0[v]" \
 -map "[v]" -r 24 -c:v libx264 -crf 16 -pix_fmt yuv420p /data/build/ep1_final/base_final_v5.mp4
echo "[2/6] faudio_v5"
ffmpeg -hide_banner -loglevel error -y -i /data/build/ep1_r19_d01.mp4 -f lavfi -t 4.5 -i anullsrc=r=32000:cl=stereo \
 -filter_complex "[0:a]atrim=0:7.125,asetpts=PTS-STARTPTS,afade=t=out:st=7.110:d=0.015[a1];[0:a]atrim=8.0:19.75,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.015[a2];[1:a]asetpts=PTS-STARTPTS[sil];[0:a]atrim=start=19.75,asetpts=PTS-STARTPTS[a3];[a1][a2][sil][a3]concat=n=4:v=0:a=1[a]" \
 -map "[a]" -c:a aac -b:a 192k /data/build/ep1_final/faudio_v5.m4a
echo "[3/6] layers+subs (cf5)"
cd /tmp/comp && python3 cf5.py
echo "[4/6] mux pre"
ffmpeg -hide_banner -loglevel error -y -i /tmp/comp/final5/ep1_final_video.mp4 -i /data/build/ep1_final/faudio_v5.m4a \
 -map 0:v -map 1:a -c copy -movflags +faststart /data/build/ep1_final/ep1_final_1080_v5_pre.mp4
echo "[5/6] dark bed (ba5)"
cd /tmp/comp && python3 ba5.py
echo "[6/6] mux final"
ffmpeg -hide_banner -loglevel error -y -i /data/build/ep1_final/ep1_final_1080_v5_pre.mp4 -i /tmp/comp/final5/bed_v5.wav \
 -map 0:v -map 1:a -c:v copy -c:a aac -b:a 192k -movflags +faststart /data/build/ep1_final/ep1_final_1080_v5.mp4
ffprobe -v error -show_entries format=duration -of csv=p=0 /data/build/ep1_final/ep1_final_1080_v5.mp4
echo ALL_DONE
