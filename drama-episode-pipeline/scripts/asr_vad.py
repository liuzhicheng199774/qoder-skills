import sys, json
from faster_whisper import WhisperModel

# 与 asr_ts.py 同尺子，只多两条：vad_filter 开（尾静音必假阳性）、
# 另出一条 RMS 包络（50ms 窗）用来对照"嘴动的时间窗"与"有音的时间窗"是否重合。
import numpy as np
import subprocess

wav = sys.argv[1]
model = WhisperModel("small", device="cpu", compute_type="int8")
segs, info = model.transcribe(wav, language="zh", beam_size=5, word_timestamps=False, vad_filter=True)
out = [{"start": round(s.start, 3), "end": round(s.end, 3), "text": s.text.strip()} for s in segs]
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", wav, "-f", "s16le", "-"], capture_output=True).stdout
a = np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0
win = int(0.05 * 16000)
env = np.array([np.sqrt(np.mean(a[i:i + win] ** 2)) for i in range(0, len(a) - win, win)])
th = max(env.mean() * 1.5, 0.01)
on = [(round(i * 0.05, 2), round((i + 1) * 0.05, 2)) for i, v in enumerate(env) if v > th]
runs, cur = [], None
for s, e in on:
    if cur and abs(s - cur[1] - 0.05) < 1e-6:
        cur[1] = e
    else:
        cur = [s, e]
        runs.append(cur)
runs = [r for r in runs if r[1] - r[0] >= 0.10]
print(json.dumps({"file": wav, "dur": round(info.duration, 3), "asr": out,
                  "rms_windows>=0.10s": runs}, ensure_ascii=False))
