// 角色↔音色的唯一依据。照 LibTV 的建模：音色是挂在**人物主体**上的资产属性，不是提示词里的形容词
// （他们原文「仅主体为人物时支持音色绑定和使用」）。EP1.json 的段里只登记绑定关系
// （label / sp / asset），文件路径与音色描述由这里解析；check.mjs 的闸15 负责让三处
// ——voices.json、提示词的 <Audio N> 定义行、build_voice_ref.mjs 出的锚点工作流——不可能悄悄分家。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const VOICES_PATH = path.join(HERE, 'voices.json');

export function loadVoices(p = VOICES_PATH) {
  const v = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!v.voices) throw new Error(`${p} 里没有 voices 区`);
  for (const [k, x] of Object.entries(v.voices)) {
    if (x.kind !== '人物') throw new Error(`${k}：只有 kind=人物 能绑音色（闸15 口径），这里是 ${x.kind}`);
    for (const f of ['name_cn', 'voice_cn', 'voice_en'])
      if (!String(x[f] || '').trim()) throw new Error(`${k} 缺 ${f}：中文与英文必须成对，英文只有一份`);
    for (const f of ['line_cn', 'acting_cn', 'acting_en'])
      if (!String((x.anchor || {})[f] || '').trim()) throw new Error(`${k} 缺 anchor.${f}`);
    if (x.render) for (const f of ['library', 'ks_wav', 'local_wav'])
      if (!String((x.files || {})[f] || '').trim()) throw new Error(`${k} render=true 但缺 files.${f}`);
  }
  return v;
}

// 段的 ref_audios 条目 → 拿去提交/渲染的完整形态
export function resolveAudio(V, entry, ROOT) {
  const v = V.voices[entry.asset];
  if (!v) throw new Error(`ref_audios 里的 asset=${entry.asset} 在 voices.json 里不存在`);
  const q = (v.files || {}).qc || null;
  return {
    label: entry.label, sp: entry.sp, asset: entry.asset,
    name_cn: v.name_cn, voice_cn: v.voice_cn, voice_en: v.voice_en,
    role: `${v.name_cn}的音色锚点：${v.voice_cn}`,
    local: v.files.local_wav, remote: v.files.ks_wav, library: v.files.library,
    ready: fs.existsSync(path.join(ROOT, v.files.local_wav)),
    // qc 是实测数字（record_voice_qc.mjs 写进 voices.json 的）：闸14 拿它做 fail-closed 判定，
    // 免得"文件在了"就被当成"已验收"。
    qc: q,
  };
}

// 待渲染的音色（build_voice_ref.mjs 与闸15 共用同一份筛法）
export function renderList(V) {
  return Object.keys(V.voices).filter(k => V.voices[k].render).sort().map(k => ({ id: k, ...V.voices[k] }));
}

// —— 闸16 语速尺子：中文"开口的单位数" = 汉字 + 整块数字 + 英文单词，标点不占口 ——
export const unitsOf = t => ((t || '').match(/[\u4e00-\u9fff]|\d+|[A-Za-z][A-Za-z'’-]*/g) || []);

// 尺子的数只认 voices.json 的 _语速.bands（来源与推导写在同一块里）。
// 缺字段就抛：宁可整条闸红，不许它悄悄退回代码里的常量。
const BAND_FIELDS = ['min', 'lo', 'hi', 'max', 'line_max', 'anchor_floor', 'anchor_cps', 'pause_s'];
export function rateBands(V) {
  const b = (V._语速 || {}).bands;
  if (!b) throw new Error('voices.json 的 _语速 里没有 bands：闸16 的尺子没处读');
  const miss = BAND_FIELDS.filter(f => typeof b[f] !== 'number');
  if (miss.length) throw new Error(`voices.json 的 _语速.bands 缺/非数字：${miss.join('、')}`);
  return b;
}

// 闸17 SIM 的尺子同一条规矩：阈值只认 voices.json 的 _SIM.bands（标定数据与结论就写在它上面那一块）。
const SIM_FIELDS = ['vs_prev_floor', 'self_zero', 'separation_report_only'];
export function simBands(V) {
  const b = (V._SIM || {}).bands;
  if (!b) throw new Error('voices.json 的 _SIM 里没有 bands：闸17 的尺子没处读');
  const miss = SIM_FIELDS.filter(f => typeof b[f] !== 'number');
  if (miss.length) throw new Error(`voices.json 的 _SIM.bands 缺/非数字：${miss.join('、')}`);
  return b;
}

// 一句的语速。span 用"说满的时长"（台词面是窗口 at→ends，锚点面是实测跨度），// 不用整窗时长——窗尾留白是气口，不该算进分母。grade：red 拦 / soft 提醒 / green 绿区 / null 没法算。
export function lineRate(text, span, bands) {
  const units = unitsOf(text).length;
  if (!(span > 0) || !units) return { units, span: span || 0, cps: null, grade: null, secAtLo: null, secAtHi: null };
  const cps = units / span;
  return {
    units, span, cps,
    secAtLo: units / bands.lo,
    secAtHi: units / bands.hi,
    grade: cps > bands.max || cps < bands.min ? 'red' : (cps < bands.lo || cps > bands.hi ? 'soft' : 'green'),
  };
}

// 锚点句配不配得上它的 render_seconds：装得下（硬）与不空窗（软）。
// spanSaid 传 files.qc.asr_span（两探针对上才登记），没有就只按窗口核。
export function anchorRate(V, id, spanSaid) {
  const bands = rateBands(V);
  const a = (V.voices[id] || {}).anchor || {};
  const line = a.line_cn || '';
  const units = unitsOf(line).length;
  const pause = (line.match(/[，、；：]/g) || []).length;
  const rs = typeof a.render_seconds === 'number' ? a.render_seconds : null;
  const meas = spanSaid ? lineRate(line, spanSaid, bands) : null;
  return {
    bands, line, units, pause, render_seconds: rs,
    need: rs === null ? null : units / bands.anchor_cps + pause * bands.pause_s,
    cap: rs === null ? null : Math.floor((rs - pause * bands.pause_s) * bands.anchor_cps),
    density: rs === null ? null : units / rs,
    fits: rs === null ? null : (units / bands.anchor_cps + pause * bands.pause_s) <= rs,
    empty: rs === null ? null : units / rs < bands.anchor_floor,
    measured: meas,
  };
}

