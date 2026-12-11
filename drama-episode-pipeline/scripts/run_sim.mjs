// 闸17 的数据面：把每条锚点"这一版产物"与"上一版产物"（还有需要时其他角色的产物）拿去 KS 上算 SIM。
// 算法与插件 speech_verification.py 的 _speaker_cosine 是同一条（WavLMForXVector + 16k 单声道 + L2 归一化余弦），
// 所以我们外部算出来的数，和以后把 speaker_check_mode 打开后节点自己报的数可以互相印证。
// 用法：node run_sim.mjs --voices=<剧目录>/shots/voices.json   （只读 KS 上的音频，写的是这份 voices.json 的 files.qc.sim）
//   不带 --voices 时退回脚本旁边的 voices.json（仅当剧本就放在 skill 旁时才存在）；跨剧复用必须显式给路径。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadVoices, simBands } from './voices.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VP = (process.argv.find(a => a.startsWith('--voices=')) || '').slice(9) || path.join(HERE, 'voices.json');
if (!fs.existsSync(VP)) throw new Error(`voices.json 不在：${VP}（skill 里的通用脚本要 --voices=<剧目录>/shots/voices.json）`);
const PROBE_LOCAL = path.join(HERE, 'sim_anchor.py');
const KS = 'KS';
const PY = '/data/venv042/bin/python';
const PROBE = '/data/build/sim_anchor.py';
const MODEL = '/data/ComfyUI-0.38/models/TTS/wavlm-base-plus-sv';
const IN = '/data/ComfyUI-0.38/input';

const V = loadVoices(VP);
const B = simBands(V);   // 阈值只认 _SIM.bands；读不到就抛，不许退回代码里的常量

// 探针要先和 KS 上那份一致，否则算数的可能是旧算法
const local = crypto.createHash('md5').update(fs.readFileSync(PROBE_LOCAL)).digest('hex');
const remote = String(execFileSync(KS === 'KS' ? 'ssh' : 'ssh', [KS, `md5sum ${PROBE}`], { encoding: 'utf8' })).trim().split(/\s+/)[0];
if (local !== remote) {
  console.log(`KS 上的探针与本文件不一致（${remote} ≠ ${local}），先 scp 过去`);
  execFileSync('scp', [PROBE_LOCAL, `${KS}:${PROBE}`]);
}

const rendered = Object.entries(V.voices).filter(([, v]) => v.render && v.files && v.files.qc);
if (rendered.length < 2) throw new Error(`排产并且有实测的音色只有 ${rendered.length} 条，跨产物比对没意义`);
const labels = [];
for (const [id, v] of rendered) {
  labels.push(`${id}=${IN}/${v.files.ks_wav}`);
  if (v.files.prev_ks_wav) labels.push(`${id}#prev=${IN}/${v.files.prev_ks_wav}`);
}
console.log(`送去算的：${labels.map(l => l.split('=')[0]).join(' ')}`);

const out = execFileSync('ssh', [KS, [PY, PROBE, MODEL, ...labels].join(' ')], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const J = JSON.parse(out.slice(out.indexOf('{')));

const selfMin = Math.min(...J.self_checks.map(x => x.self_sim));
if (!(selfMin >= B.self_zero)) throw new Error(`零点没对齐：最小的自比余弦是 ${selfMin}（要求 ≥${B.self_zero}），这份 SIM 不作数，voices.json 不写`);
const simOf = (a, b) => { const p = J.pairs.find(x => (x.a === a && x.b === b) || (x.a === b && x.b === a)); return p ? p.sim : null; };

const at = new Date().toISOString();
const rows = [];
for (const [id] of rendered) {
  const f = V.voices[id].files;
  const cross = {};
  for (const [oid] of rendered) if (oid !== id) { const s = simOf(id, oid); if (s !== null) cross[oid] = s; }
  const vsPrev = f.prev_ks_wav ? simOf(id, `${id}#prev`) : null;
  if (f.prev_ks_wav && vsPrev === null) throw new Error(`${id} 登记了 prev_ks_wav 却没算出这一对，探针输出不完整，不写`);
  f.qc.sim = { at, model: MODEL.split('/').pop(), self_min: selfMin, vs_prev: vsPrev, cross };
  rows.push({ id, vsPrev, sep: f.derived_from ? simOf(id, f.derived_from) : null, cross });
}
fs.writeFileSync(VP, JSON.stringify(V, null, 2) + '\n');

for (const r of rows) {
  const cs = Object.entries(r.cross).map(([k, v]) => `${k} ${v.toFixed(4)}`).join(' · ');
  console.log(`  ${r.id}：同身份跨产物 ${r.vsPrev === null ? '（首版，没有上一条可比）' : r.vsPrev.toFixed(4) + (r.vsPrev >= B.vs_prev_floor ? ' ✓' : ' ✗ 低于 ' + B.vs_prev_floor)}`
    + `｜其他嗓子 ${cs || '—'}`);
  if (r.sep !== null && r.sep !== undefined)
    console.log(`      与本体（${V.voices[r.id].derived_from}）的余弦 ${r.sep.toFixed(4)}：这把尺子分不开他俩，也证明不了"分得开"——能不能听出来归你耳朵（_SIM.bands.separation_report_only=${B.separation_report_only} 只当报告线，不拦）`);
}
console.log(`已写回 voices.json（files.qc.sim，${rows.length} 条；零点自比最低 ${selfMin}）`);
