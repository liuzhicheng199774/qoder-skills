// 把 litegraph 形态的工作流 JSON 转成 /api/prompt 要的 API 形态，并可提交到 KS。
// 用法：
//   node shots/wf_api.mjs <工作流.json>            # 只转换并打印，不发出去
//   node shots/wf_api.mjs <工作流.json> --submit   # 转换后 POST 到 KS，打印 prompt_id
//   node shots/wf_api.mjs <工作流.json> --submit --wait   # 提交并轮询到跑完，打印每个输出节点的产物
// widget 对号：位置数组与 schema 数量一致时按位置；否则用 widgets_values_named 按名字（前端伪 widget 不参与）。
import fs from 'node:fs';
import path from 'node:path';

const KS = process.env.KS_API || 'http://<YOUR-KS-HOST>:<PORT>';
const FILE = process.argv[2];
const SUBMIT = process.argv.includes('--submit');
const WAIT = process.argv.includes('--wait');
if (!FILE) { console.error('用法: node shots/wf_api.mjs <wf.json> [--submit] [--wait]'); process.exit(2); }

const CACHE = path.resolve(import.meta.dirname, '..', '_obj_all.json');
let INFO;
try {
  const r = await fetch(`${KS}/api/object_info`, { signal: AbortSignal.timeout(120000) });
  INFO = await r.json();
  fs.writeFileSync(CACHE, JSON.stringify(INFO));
} catch (e) {
  console.log('（object_info 取不到，用本地缓存：' + e.message + '）');
  INFO = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
}

const wf = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const FRONTEND_ONLY = new Set(['MarkdownNote', 'Note', 'Reroute', 'PrimitiveNode', 'GroupNode']);
const nodes = wf.nodes.filter(n => !FRONTEND_ONLY.has(n.type) && (n.mode || 0) === 0);
const byId = Object.fromEntries(nodes.map(n => [n.id, n]));

const graph = {};
const notes = [];
const isWidget = (v) => {
  if (v[1]?.forceInput) return false;
  const t = v[0];
  // BDGROUP = 导演台"采样设置/高级采样/性能"那三个分组标题条。它只是 UI 折行，
  // 但节点把它声明成 required（default 是中文标题），前端提交时照样带上这个字符串，
  // 我们在转换时把它剔掉就会被 /api/prompt 判 "Required input is missing: bd_grp_sample"。
  // COMFY_DYNAMICCOMBO_V3 = SaveVideo 的 format/codec 这种"选了 A 才出现 A.x"的联动下拉。
  // 它同样是 required（10-22 就是栽在这：剔掉 format 后 5 段采样 38 分钟全跑完，
  // 最后 SaveVideo.execute() missing 1 required positional argument: 'format' 整单标 error）。
  return Array.isArray(t) || ['STRING', 'INT', 'FLOAT', 'BOOLEAN', 'COMBO', 'BDGROUP', 'COMFY_DYNAMICCOMBO_V3'].includes(t);
};
for (const n of nodes) {
  const def = INFO[n.type];
  if (!def) throw new Error(`类名 ${n.type}(#${n.id}) 在 KS 上没有`);
  const req = def.input?.required || {}, opt = def.input?.optional || {};
  const inputs = {};
  // 1) 连线
  for (const [i, slot] of (n.inputs || []).entries()) {
    if (slot.link == null) continue;
    const L = wf.links.find(x => x[0] === slot.link);
    if (!L) throw new Error(`节点 ${n.id}.${slot.name} 的 link ${slot.link} 找不到`);
    const src = wf.nodes.find(x => x.id === L[1]);
    if (!src) throw new Error(`link ${L[0]} 的源节点缺失`);
    if ((src.mode || 0) !== 0) { notes.push(`  跳过：${n.type}(#${n.id}).${slot.name} 连的是被静音的节点 ${src.id}`); continue; }
    // 源节点 id 必须是字符串：KS 这版（0.42.1）的 validate_inputs 拿原值直接查 prompt 字典，
    // 数字 14 查不到键 "14" 就 KeyError（"Exception when validating node"）。
    // 已跑通的那批提交（gen_ep1_assets.mjs）用的就是字符串 id。
    inputs[slot.name] = [String(src.id), L[2]];
  }
  // 2) widget
  const widgetSpec = {};
  const list = [];
  for (const [k, v] of Object.entries(req)) if (isWidget(v)) { list.push(k); widgetSpec[k] = v; }
  for (const [k, v] of Object.entries(opt)) if (isWidget(v)) { list.push(k); widgetSpec[k] = v; }
  const linked = new Set(Object.keys(inputs));
  const want = list.filter(k => !linked.has(k));
  const named = n.widgets_values_named;
  if (named && Object.keys(named).length) {
    for (const k of want) {
      if (k in named) inputs[k] = named[k];
      else notes.push(`  注意：${n.type}(#${n.id}) 的 ${k} 在命名表里没有，将由 ComfyUI 用默认值`);
    }
  } else {
    const wv = n.widgets_values || [];
    if (wv.length !== want.length) throw new Error(`${n.type}(#${n.id})：位置式 widget ${wv.length} 个，schema 需要 ${want.length} 个（${want.join(',')}），且没有 widgets_values_named 可对号`);
    want.forEach((k, i) => { inputs[k] = wv[i]; });
  }
  graph[String(n.id)] = { class_type: n.type, inputs, _meta: { title: (n.properties && n.properties.cn_title) || n.title || n.type } };
}

const outputs = Object.entries(graph).filter(([, g]) => /Save|Preview|ShowImage|ShowText/.test(g.class_type)).map(([id]) => id);
console.log(`API 形态：${Object.keys(graph).length} 个节点（${nodes.length} 个参与执行，静音/前端节点已剔除）· 输出节点 ${outputs.join(', ') || '无'}`);
// --dump= 把将要提交的身体落盘，用于对着服务端报错核键名/引用（不提交也能看）
const DUMP = (ARGV_FIND('--dump=') || '').slice(7);
function ARGV_FIND(p) { return process.argv.slice(2).find(a => a.startsWith(p)); }
if (DUMP) { fs.writeFileSync(DUMP, JSON.stringify({ prompt: graph, client_id: 'ym-ep1-voice' }, null, 1)); console.log(`  已落盘提交体 → ${DUMP}`); }
for (const [id, g] of Object.entries(graph)) {
  for (const [k, v] of Object.entries(g.inputs)) {
    if (Array.isArray(v) && v.length >= 2) {
      const src = String(v[0]);
      if (!graph[src]) console.log(`  ✗ 引用不到源节点：#${id}.${k} → ${src}（图里没有这个键）`);
      else if (typeof v[0] === 'number') console.log(`  ✗ #${id}.${k} 的源 id 是数字 ${src}，KS 0.42 的 validate_inputs 会 KeyError（要字符串）`);
    }
  }
}
if (!SUBMIT) console.log(JSON.stringify(graph, null, 1).slice(0, 3000) + '\n…（截断，完整长度 ' + JSON.stringify(graph).length + ' 字节）');
notes.forEach(x => console.log(x));

if (!SUBMIT) { console.log('\n要提交：加 --submit'); process.exit(0); }

const res = await fetch(`${KS}/api/prompt`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ prompt: graph, client_id: 'ym-ep1-voice' }),
  signal: AbortSignal.timeout(30000),
});
const txt = await res.text();
if (!res.ok) { console.error('✗ 提交被拒', res.status, txt.slice(0, 1200)); process.exit(1); }
const pid = JSON.parse(txt).prompt_id;
console.log(`✓ 已提交 prompt_id=${pid}`);
if (!WAIT) { console.log('看进度：GET /api/history/' + pid + '　或直接开 KS 页面'); process.exit(0); }

const t0 = Date.now();
for (;;) {
  await new Promise(r => setTimeout(r, 10000));
  const h = await (await fetch(`${KS}/api/history/${pid}`, { signal: AbortSignal.timeout(20000) })).json();
  if (h[pid]) {
    const o = h[pid].outputs || {};
    for (const [id, v] of Object.entries(o)) {
      for (const f of (v.audio || [])) console.log(`  节点 ${id} 音频 → ${f.subfolder ? f.subfolder + '/' : ''}${f.filename} (${f.dtype || ''})`);
      for (const m of (v.messages || [])) if (m[1]?.event === 'execution_error') console.log('  ✗ 执行错误', JSON.stringify(m[1]).slice(0, 400));
    }
    const st = h[pid].status || {};
    console.log(`状态 ${st.status_str || '?'} · 用时 ${((Date.now() - t0) / 60000).toFixed(1)} 分钟`);
    process.exit(st.status_str === 'success' ? 0 : 1);
  }
  const el = ((Date.now() - t0) / 60000);
  if (el > 40) { console.log(`40 分钟还没出结果（提交后 ${el.toFixed(1)} 分钟），先停在这里，别把它当失败`); process.exit(3); }
}
