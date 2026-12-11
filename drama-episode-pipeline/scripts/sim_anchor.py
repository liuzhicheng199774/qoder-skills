# 说话人相似度（SIM）尺子：与插件 speech_verification.py 的 _speaker_cosine 同一条算法——
# 立体声取均值降单声道 → 非 16kHz 则重采样 → Wav2Vec2FeatureExtractor + WavLMForXVector(CPU) →
# L2 归一化 → 余弦。这样我们外部量的数与把 speaker_check_mode 打开后节点自己报的数可以互相印证。
# 用法：python sim_anchor.py <模型目录> 标签=文件.wav [标签=文件.wav ...]
import json
import sys

import numpy as np
import torch
import torchaudio
from transformers import Wav2Vec2FeatureExtractor, WavLMForXVector

model_dir = sys.argv[1]
items = []
for arg in sys.argv[2:]:
    label, path = arg.split('=', 1)
    wav, sr = torchaudio.load(path)
    # 解码先自证：拿 wave 头里的帧数对一遍。torchaudio 后端坏了会给出空张量，那会让所有 SIM 变成同一串 0，
    # 看着像"嗓子高度一致"——尺子必须在能证明它读到了声音之后才许用。
    import contextlib
    import wave
    with contextlib.closing(wave.open(path)) as w:
        hdr_frames, hdr_sr, hdr_ch = w.getnframes(), w.getframerate(), w.getnchannels()
    got = wav.shape[-1]
    if got == 0 or abs(got / sr - hdr_frames / hdr_sr) > 0.02 or wav.shape[0] != hdr_ch:
        raise SystemExit('%s 解码对不上头：%s 样本/%dHz/%d声道 vs 头里 %s 帧/%dHz/%d声道' % (
            label, got, sr, wav.shape[0], hdr_frames, hdr_sr, hdr_ch))
    # 降单声道：torchaudio.load 给的是 [声道, 帧]，所以在这里按 dim=0 折；插件那边是 [批, 声道, 帧]，
    # 它 mean(dim=1) 再取 mono[0]，两条路折出来的都是同一条 [帧]。折错维度会得到长度 2 的"音频"，
    # 模型里 conv1d 直接崩，或者更坏——所有 SIM 都算出一个看起来很像样的假数。
    mono = torch.nan_to_num(wav.to(torch.float32))
    mono = mono.mean(dim=0) if mono.ndim == 2 else mono.mean(dim=1)[0]
    if mono.ndim != 1:
        raise SystemExit('%s 降声道后不是 1 维（%s），探针口径错了' % (label, tuple(mono.shape)))
    if sr != 16000:
        mono = torchaudio.functional.resample(mono, sr, 16000)
    mono = mono.numpy()
    # 尺子能用的前提：折完还是整段声音，且真有声。只证解码不够，折错维度时解码那一步照样是绿的。
    want_secs = hdr_frames / hdr_sr
    peak = float(np.max(np.abs(mono)))
    if abs(mono.shape[0] / 16000 - want_secs) > 0.02 or not (peak > 0.001):
        raise SystemExit('%s 折完的声道不对：%d 样本≈%.3fs（头里 %.3fs）峰值 %.5f' % (
            label, mono.shape[0], mono.shape[0] / 16000, want_secs, peak))
    items.append((label, mono))
    print('# %s 时长 %.2fs 原采样率 %d 原声道 %d 峰值 %.3f' % (
        label, mono.shape[0] / 16000, sr, wav.shape[0], peak), file=sys.stderr)

extractor = Wav2Vec2FeatureExtractor.from_pretrained(model_dir, local_files_only=True)
model = WavLMForXVector.from_pretrained(model_dir, local_files_only=True).to('cpu').eval()

def cos(a, b):
    enc = extractor([a, b], sampling_rate=16000, padding=True, return_tensors='pt')
    emb = torch.nn.functional.normalize(model(**enc).embeddings, dim=-1).cpu()
    return float(torch.nn.functional.cosine_similarity(emb[0], emb[1], dim=0))

pairs = []
with torch.inference_mode():
    # 尺子的零点：每一条音频自己对自己必须≈1.0，不到 1 说明这条管线有问题，后面的数一律不作数。
    self_checks = []
    for lbl, arr in items:
        s = round(cos(arr, arr), 4)
        self_checks.append({'file': lbl, 'self_sim': s})
        if s < 0.999:
            raise SystemExit('%s 自己对自己的余弦只有 %s，零点没对齐，这份 SIM 不作数' % (lbl, s))
    for i in range(len(items)):
        for j in range(i + 1, len(items)):
            pairs.append({'a': items[i][0], 'b': items[j][0], 'sim': round(cos(items[i][1], items[j][1]), 4)})

print(json.dumps({'model': model_dir, 'self_checks': self_checks, 'pairs': pairs}, ensure_ascii=False, indent=1))
