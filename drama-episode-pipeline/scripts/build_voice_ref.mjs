// 生成「H3 音频参考」工作流：用 KS 上的 minimax-h3-audio-T8 原生语音链，
// 为 shots/voices.json 里 render=true 的角色（当前 A02 林一鸣 / A03 王宏伟）各出一条音色锚点音频。
// 嗓子、锚点句、表演指示全部从 voices.json 读——那张表是「角色↔音色」的唯一依据（照 LibTV：音色挂在人物主体上）。
// 模型、CLIP、视频 VAE、音频 VAE 四个加载器与 sage 补丁全部照抄 _base_yicai.json 的可用接线，不自己造。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BASE = path.resolve(ROOT, '..', '_base_yicai.json');
const VOICES_JSON = path.join(HERE, 'voices.json');
const OUT = path.resolve(ROOT, 'H3音色锚点_EP1.json');

const SEED = 20261022;

// 参考音频里说的句子一律不复用目标台词（skill 规矩：只参照音色时不得把原对白带进目标视频）。
const VT = JSON.parse(fs.readFileSync(VOICES_JSON, 'utf8')).voices;
// --only=A02,G01 ：只排产指定音色（新集增量渲染，已有 qc 的不陪跑）；render 语义本身不动。
const ONLY = (process.argv.find(a => a.startsWith('--only=')) || '').split('=')[1];
const want = ONLY ? new Set(ONLY.split(',')) : null;
const skipped = Object.keys(VT).filter(k => !VT[k].render || (want && !want.has(k))).sort();
const VOICES = Object.keys(VT).filter(k => VT[k].render && (!want || want.has(k))).sort().map((id, i) => {
  const v = VT[id], a = v.anchor || {};
  if (v.kind !== '人物') throw new Error(`${id} 的 kind=${v.kind}：只有人物主体能绑音色（LibTV 口径），场景/道具卡不许出现在这里`);
  if (!v.voice_cn || !v.voice_en) throw new Error(`${id} 缺 voice_cn 或 voice_en：中文是他编辑面，英文进 voice_description 也进提示词定义行，只有一份`);
  if (!a.line_cn || !a.acting_cn || !a.acting_en) throw new Error(`${id} 的 anchor 缺 line_cn / acting_cn / acting_en`);
  if (typeof a.render_seconds !== 'number' || a.render_seconds < 5.17 || a.render_seconds > 15.08)
    throw new Error(`${id} 的 render_seconds 不在 SpeechStudioT8 允许的 5.17–15.08 区间`);
  if (!v.files || !v.files.library || !v.files.ks_wav) throw new Error(`${id} 缺 files.library / files.ks_wav`);
  return {
    id, slot: i + 1, name_cn: v.name_cn, speaker_tag: (v.speaker_tags || [])[0] || '',
    speaker_id: v.files.speaker_id || v.files.library, library: v.files.library,
    cn_title: `${v.name_cn} · ${(v.speaker_tags || []).join('')}`,
    voice_description: v.voice_en,
    text: a.line_cn,
    acting_direction: a.acting_en,
    emotion: a.emotion, emotion_intensity: a.emotion_intensity, space: a.space,
    render_seconds: a.render_seconds, target_units: a.target_units, max_units: a.max_units,
    ks_wav: v.files.ks_wav, local_wav: v.files.local_wav,
  };
});
if (!VOICES.length) throw new Error('voices.json 里没有 render=true 的音色');

// —— litegraph 装配辅助 ——
const nodes = [];
const links = [];
let linkId = 1;

function node(id, type, title, pos, widgetNames, widgets) {
  const n = {
    id, type, pos, size: [340, 120], flags: {}, order: nodes.length, mode: 0,
    inputs: [], outputs: [], properties: { cn_title: title }, widgets_values: widgets,
    widgets_values_named: Object.fromEntries(widgetNames.map((k, i) => [k, widgets[i]])),
  };
  n._w = widgetNames;
  nodes.push(n);
  return n;
}
function outSlot(n, name, type) {
  n.outputs.push({ name, type, links: [] });
  return n.outputs.length - 1;
}
function inSlot(n, name, type) {
  let s = n.inputs.find(x => x.name === name);
  if (!s) { n.inputs.push({ name, type, link: null }); s = n.inputs[n.inputs.length - 1]; }
  return n.inputs.indexOf(s);
}
function connect(a, aName, b, bName, type) {
  const ai = outSlotIndex(a, aName), bi = inSlot(b, bName, type);
  const id = linkId++;
  links.push([id, a.id, ai, b.id, bi, type]);
  a.outputs[ai].links.push(id);
  b.inputs[bi].link = id;
}
function outSlotIndex(n, name) {
  const i = n.outputs.findIndex(x => x.name === name);
  if (i < 0) throw new Error(`节点 ${n.id}(${n.type}) 没有输出槽 ${name}`);
  return i;
}

// —— 共享加载器（照抄 _base_yicai：1 UNETLoader / 2 CLIPLoader / 3 video VAE / 4 audio VAE / 15 sage 补丁）——
const base = JSON.parse(fs.readFileSync(BASE, 'utf8'));
const bnet = t => base.nodes.find(n => n.type === t);
const unet = bnet('UNETLoader'), clip = bnet('CLIPLoader'), vvae = bnet('VAELoader');
const avae = base.nodes.filter(n => n.type === 'VAELoader')[1];
const sage = bnet('MiniMaxH3MemoryEfficientSageAttentionPatch');

const N1 = node(1, 'UNETLoader', 'H3 主干（与一采同一权重）', [40, 60],
  ['unet_name', 'weight_dtype'], [unet.widgets_values[0], unet.widgets_values[1]]);
outSlot(N1, 'MODEL', 'MODEL');
const N2 = node(2, 'CLIPLoader', 'CLIP（qwen3vl int8 convrot）', [40, 210],
  ['clip_name', 'type', 'device'], clip.widgets_values);
outSlot(N2, 'CLIP', 'CLIP');
const N3 = node(3, 'VAELoader', '视频 VAE', [40, 360], ['vae_name'], [vvae.widgets_values[0]]);
outSlot(N3, 'VAE', 'VAE');
const N4 = node(4, 'VAELoader', '音频 VAE', [40, 480], ['vae_name'], [avae.widgets_values[0]]);
outSlot(N4, 'VAE', 'VAE');
const N5 = node(5, 'MiniMaxH3MemoryEfficientSageAttentionPatch', '省显存注意力补丁（一采在用）', [40, 600], [], []);
inSlot(N5, 'model', 'MODEL'); outSlot(N5, 'model', 'MODEL');
connect(N1, 'MODEL', N5, 'model', 'MODEL');

let nextId = 10;
const report = [];
for (const v of VOICES) {
  const x = 520, y = 60 + (v.slot - 1) * 640;
  const P = node(nextId++, 'MiniMaxH3VoiceProfileT8', `音色档案 ${v.id}`, [x, y],
    ['voice_mode', 'speaker_id', 'voice_description', 'language', 'rights_confirmed',
      'reference_start_seconds', 'reference_duration_seconds', 'highpass_60hz', 'peak_limit_minus_3_dbfs'],
    ['described_voice', v.speaker_id, v.voice_description, 'Chinese', false, 0, 0, true, true]);
  inSlot(P, 'reference_audio', 'AUDIO');
  outSlot(P, 'voice_profile', 'H3_T8_VOICE_PROFILE');
  outSlot(P, 'prepared_reference_audio', 'AUDIO');
  outSlot(P, 'report_json', 'STRING');

  // replace_existing=true：这条库记录是 voices.json 派生出来的资产，重渲（改嗓子或改锚点句）就该覆盖。
  //   false 会在第二次跑时抛 FileExistsError（实测：voice profile 'ep1_A02_lin' already exists），那是假故障。
  const LB = node(nextId++, 'MiniMaxH3VoiceLibrarySaveT8', `存进音色库 ${v.library}`, [x + 400, y - 60],
    ['library_name', 'replace_existing'], [v.library, true]);
  inSlot(LB, 'voice_profile', 'H3_T8_VOICE_PROFILE');
  outSlot(LB, 'voice_profile', 'H3_T8_VOICE_PROFILE');
  outSlot(LB, 'report_json', 'STRING');
  connect(P, 'voice_profile', LB, 'voice_profile', 'H3_T8_VOICE_PROFILE');

  const PL = node(nextId++, 'MiniMaxH3SpeechPlanT8', `台词计划 ${v.id}`, [x + 400, y + 120],
    ['text', 'language', 'acting_direction', 'emotion', 'emotion_intensity', 'space', 'chunking', 'target_units', 'max_units'],
    [v.text, 'Chinese', v.acting_direction, v.emotion, v.emotion_intensity, v.space,
      'single_segment', v.target_units, v.max_units]);
  inSlot(PL, 'voice_profile', 'H3_T8_VOICE_PROFILE');
  outSlot(PL, 'speech_plan', 'H3_T8_SPEECH_PLAN');
  outSlot(PL, 'plan_json', 'STRING');
  connect(LB, 'voice_profile', PL, 'voice_profile', 'H3_T8_VOICE_PROFILE');

  const ST = node(nextId++, 'MiniMaxH3SpeechStudioT8', `语音渲染 ${v.id}`, [x + 800, y + 40],
    ['segment_index', 'seed', 'render_seconds', 'resolution', 'steps', 'sampler_name', 'scheduler',
      'shift_video', 'shift_audio', 'trim_mode', 'verify_mode', 'asr_model_directory', 'asr_language',
      'min_similarity', 'unload_asr_after_verify', 'speaker_check_mode', 'speaker_model_directory',
      'min_speaker_similarity', 'unload_speaker_after_verify', 'peak_limit_dbfs', 'release_policy'],
    [0, SEED, v.render_seconds, 32, 20, 'res_multistep', 'simple', 12, 3,
      'none', 'off', '', 'auto', 0.85, true, 'off', '', 0.86, true, -1, 'clear_execution_cache']);
  for (const [nm, tp] of [['model', 'MODEL'], ['clip', 'CLIP'], ['video_vae', 'VAE'], ['audio_vae', 'VAE'],
    ['voice_profile', 'H3_T8_VOICE_PROFILE'], ['speech_plan', 'H3_T8_SPEECH_PLAN'], ['speech_guard', 'H3_T8_SPEECH_GUARD']]) inSlot(ST, nm, tp);
  ['audio', 'conditioned_prompt', 'report_json', 'generated_av_latent', 'transcript',
    'text_similarity', 'speaker_similarity', 'accepted'].forEach((nm, i) =>
    outSlot(ST, nm, ['AUDIO', 'STRING', 'STRING', 'LATENT', 'STRING', 'FLOAT', 'FLOAT', 'BOOLEAN'][i]));
  connect(N5, 'model', ST, 'model', 'MODEL');
  connect(N2, 'CLIP', ST, 'clip', 'CLIP');
  connect(N3, 'VAE', ST, 'video_vae', 'VAE');
  connect(N4, 'VAE', ST, 'audio_vae', 'VAE');
  connect(P, 'voice_profile', ST, 'voice_profile', 'H3_T8_VOICE_PROFILE');
  connect(PL, 'speech_plan', ST, 'speech_plan', 'H3_T8_SPEECH_PLAN');

  const FN = node(nextId++, 'MiniMaxH3SpeechFinalizeT8', `收尾释放 ${v.id}`, [x + 1240, y + 120],
    ['release_policy'], ['clear_execution_cache']);
  inSlot(FN, 'audio', 'AUDIO'); inSlot(FN, 'upstream_report', 'STRING'); inSlot(FN, 'speech_guard', 'H3_T8_SPEECH_GUARD');
  outSlot(FN, 'audio', 'AUDIO'); outSlot(FN, 'report_json', 'STRING');
  connect(ST, 'audio', FN, 'audio', 'AUDIO');
  connect(ST, 'report_json', FN, 'upstream_report', 'STRING');

  const SV = node(nextId++, 'SaveAudio', `存盘 ${v.id}`, [x + 1620, y + 160],
    ['filename_prefix'], [`audio/${v.library}`]);
  inSlot(SV, 'audio', 'AUDIO');
  connect(FN, 'audio', SV, 'audio', 'AUDIO');

  const PV = node(nextId++, 'PreviewAny', `报告 ${v.id}`, [x + 1620, y + 300], [], []);
  inSlot(PV, 'source', '*'); outSlot(PV, 'STRING', 'STRING');
  connect(FN, 'report_json', PV, 'source', 'STRING');

  report.push({
    id: v.id, name_cn: v.name_cn, speaker_tag: v.speaker_tag, library: v.library, text: v.text,
    voice_cn: VT[v.id].voice_cn, render_seconds: v.render_seconds,
    // 实测（10-22 prompt_id 21dfa008…）：SaveAudio 落的名是 `<library>_00001.flac`（没有尾下划线），
    // 撞名会自己递增；文件名一律要从 history 里读回来，别拿这里的预测名当真。
    out_file: `audio/${v.library}_00001.flac`, ks_wav: v.ks_wav, local_wav: v.local_wav,
  });
}

const NOTE = node(nextId++, 'MarkdownNote', '说明', [40, 760], [], [NOTE_TEXT()]);
function NOTE_TEXT() {
  return [
    '## EP1 音频参考（音色锚点）',
    '',
    `**这一条链只占语音渲染，不出画面。** ${report.length} 条 7 秒锚点：` + report.map(r => `${r.id} ${r.name_cn}${r.speaker_tag ? ` ${r.speaker_tag}` : ''}`).join('、') + '。',
    '',
    '**嗓子只有一份：`shots/voices.json`**（照 LibTV 的建模，音色是挂在人物主体上的资产属性）。这个工作流的 `voice_description`、台词计划里的句子与表演指示、提示词 `<Audio N>` 的定义行，三处同源或逐字对账；要改音色就改那张表的 `voice_cn`，英文与这条链由我重出，闸15 会拦住任何一处漂。',
    '',
    `跑法：点 Queue（或直接 \`node ~/.qoder-cn/skills/drama-episode-pipeline/scripts/wf_api.mjs H3音色锚点_EP1.json --submit --wait\`），${report.length} 个 \`SaveAudio\` 各落一个文件到 \`output/${report.map(r => r.out_file).join('\` 与 \`output/')}\`（实测名以 history 为准，撞名会递增）。`,
    '',
    '**为什么参考音频里说的不是台词本身**：H3 的规矩是"只参照音色时，不许把参考音频的原始对白带进目标视频"，所以这里写的是同角色、同语气但不同句子的词。目标台词仍由 SEG-2 的 `<d>` 给。',
    '',
    '**两道自检（10-22 已跑过，命令留着复用）**：',
    '1. `node shots/pull_voice.mjs <prompt_id> --measure` —— KS 上 PyAV 量 rms/peak/有声比，另存一份到本地再用自己的 PCM16 探针复量，两份必须对得上（差 >0.05s 或 rms 明显不一致就不登记）；',
    '2. `node shots/run_asr_anchor.sh` + `node shots/record_voice_qc.mjs <prompt_id>` —— faster-whisper 回读 + `SequenceMatcher` 对齐闸（阈值 ≥0.80，数字先折成中文读法再比），对不上就是音色档案把话说糊了，重跑。实测 peak 全部 −1 dBFS（`peak_limit_dbfs` 生效）、ASR 对齐 A02 0.92 / A03 1.00 / D01 0.882。',
    '',
    '**节点内的 `verify_mode` 留 off**：它要一个本机 faster-whisper 目录路径，我没法从 HTTP 确认那个目录在不在，不想拿没核实的路径去撞错误。外部 ASR 闸是后期已经跑通过的那条，更可靠。',
    '',
    '**显存**：模型走的是与一采同一条 `UNETLoader → MemoryEfficientSageAttentionPatch`；语音只解码音频 VAE，比出画面轻得多。万一仍报注意力错，把 1 号 UNETLoader 的 MODEL 直接连到两个 Studio 的 model（绕过 5 号补丁）。实测 3 条锚点 3.5 分钟跑完。',
    '',
    `**规格与落位（实测）**：语音渲染原生就是 32000Hz/2ch/s16，7.0s 请求出 7.30s；\`SaveAudio\` 只会写 flac，\`SaveAudioAdvanced\` 在 API 形态下报 \`execute() missing 1 required positional argument: 'format'\`，所以转换在 KS 上用 PyAV 恒等重采样（\`node shots/pull_voice.mjs --pullinput\` 之外另跑 \`/data/build/flac2wav.py\`）。落位：${report.map(r => `${r.id}→input/${r.ks_wav}`).join('；')}。`,
    skipped.length ? `**本轮没排产的角色**（voices.json 里 render=false，等它们开口的那一集再渲）：${skipped.join('、')}。` : null,
  ].filter(x => x !== null).join('\n');
}
NOTE.size = [420, 620];

const wf = {
  last_node_id: nextId - 1,
  last_link_id: linkId - 1,
  nodes: nodes.map(n => {
    const o = { ...n };
    delete o._w;
    return o;
  }),
  links,
  groups: [],
  config: {},
  extra: { ds: 'ep1-voice-ref' },
  version: 0.4,
};

fs.writeFileSync(OUT, JSON.stringify(wf, null, 2));

// —— 自检：每个必需输入要么有线、要么是 widget；link 两端槽名必须存在 ——
const byId = Object.fromEntries(wf.nodes.map(n => [n.id, n]));
for (const L of wf.links) {
  const [, a, ai, b, bi] = L;
  if (!byId[a] || !byId[a].outputs[ai]) throw new Error(`link ${L[0]} 源槽不存在`);
  if (!byId[b] || !byId[b].inputs[bi]) throw new Error(`link ${L[0]} 目标槽不存在`);
  if (byId[b].inputs[bi].link !== L[0]) throw new Error(`link ${L[0]} 目标未登记`);
}
for (const n of wf.nodes) {
  if (n.type === 'PreviewAny') n.size = [240, 80];
}
console.log(`✓ ${path.basename(OUT)} · ${wf.nodes.length} 节点 / ${wf.links.length} 连线（音色取自 shots/voices.json 的 render=true）`);
report.forEach(r => console.log(`  ${r.id} ${r.name_cn} ${r.speaker_tag}｜「${r.text}」 ${r.render_seconds}s → ${r.out_file} → KS input/${r.ks_wav}`));
if (skipped.length) console.log(`  未排产（render=false）：${skipped.join('、')}`);
