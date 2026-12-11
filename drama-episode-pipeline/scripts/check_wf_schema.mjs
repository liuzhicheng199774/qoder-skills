// 校验工作流 JSON 是否真能被 KS 的 ComfyUI 装载执行：
// 逐节点比对 /api/object_info —— 类名存在、必需输入全有落点（连线或 widget）、
// widget 数量与顺序对得上、combo 值在选项里、数值在 min/max 内、布尔/字符串类型对。
// 用法：node check_voice_wf.mjs <工作流.json> [第二个...]
import fs from 'node:fs';
import path from 'node:path';

const KS = process.env.KS_API || 'http://<YOUR-KS-HOST>:<PORT>';
const files = process.argv.slice(2).filter(a => !a.startsWith('--'));
if (!files.length) { console.error('用法: node check_voice_wf.mjs <wf.json> ...'); process.exit(2); }

const res = await fetch(`${KS}/api/object_info`, { signal: AbortSignal.timeout(120000) });
if (!res.ok) { console.error('object_info 取不到', res.status); process.exit(2); }
const INFO = await res.json();

const fails = [], warns = [];

function checkValue(val, e, label) {
  const opts = Array.isArray(e.t) ? e.t : (e.t === 'COMBO' ? e.spec.options : null);
  if (opts && !Array.isArray(opts)) { warns.push(`${label}: 选项不是数组（${JSON.stringify(opts).slice(0, 80)}），跳过取值域检查`); return; }
  if (opts) {                                    // COMBO：值必须在选项里
    const ok = opts.some(o => String(o) === String(val));
    if (!ok) fails.push(`${label} = ${JSON.stringify(val).slice(0, 60)} 不在选项中`);
    return;
  }
  if (e.t === 'INT' || e.t === 'FLOAT') {
    const num = Number(val);
    if (!Number.isFinite(num)) fails.push(`${label} = ${JSON.stringify(val)} 不是数字`);
    else if (e.spec.min !== undefined && num < e.spec.min) fails.push(`${label} = ${num} 低于 min ${e.spec.min}`);
    else if (e.spec.max !== undefined && num > e.spec.max) fails.push(`${label} = ${num} 高于 max ${e.spec.max}`);
    else if (e.t === 'INT' && !Number.isInteger(num)) fails.push(`${label} = ${num} 要求整数`);
    return;
  }
  if (e.t === 'BOOLEAN') { if (typeof val !== 'boolean') fails.push(`${label} = ${JSON.stringify(val)} 要求布尔`); return; }
  if (typeof val !== 'string' && val !== null) fails.push(`${label} = ${JSON.stringify(val).slice(0, 60)} 要求字符串`);
}

for (const f of files) {
  const wf = JSON.parse(fs.readFileSync(f, 'utf8'));
  const byId = Object.fromEntries(wf.nodes.map(n => [n.id, n]));
  const linkedIn = new Set();   // "nodeId::inputName"
  for (const L of wf.links) {
    const [id, a, ai, b, bi] = L;
    const src = byId[a], dst = byId[b];
    if (!src || !dst) { fails.push(`${f}: link ${id} 端点节点缺失`); continue; }
    if (!src.outputs[ai]) { fails.push(`${f}: link ${id} 源槽 ${src.type}.${ai}`); continue; }
    if (!dst.inputs[bi]) { fails.push(`${f}: link ${id} 目标槽 ${dst.type}.${bi}`); continue; }
    if (dst.inputs[bi].link !== id) fails.push(`${f}: link ${id} 目标节点未登记该线`);
    if (src.outputs[ai].links?.indexOf(id) < 0) fails.push(`${f}: link ${id} 源节点未登记该线`);
    linkedIn.add(`${b}::${dst.inputs[bi].name}`);
    // autogrow/组槽在真 UI 存盘里是摊平成点号名的（TextEncodeQwenImage21 的 images.image_1、
    // SaveVideo 的 format.codec —— _base_yicai.json 为证）。父槽 k 只要有任一 k.xxx 落点就算有落点。
    const dot = dst.inputs[bi].name.indexOf('.');
    if (dot > 0) linkedIn.add(`${b}::${dst.inputs[bi].name.slice(0, dot)}`);
  }

  for (const n of wf.nodes) {
    const def = INFO[n.type];
    if (!def) {
      // 纯前端注册的节点不会出现在 /api/object_info（便签、原语、分线器…），不算错
      if (/^(MarkdownNote|Note|Reroute|PrimitiveNode|EasyUse|GroupNode)$/.test(n.type)) {
        warns.push(`${f}: ${n.type}(#${n.id}) 是前端节点，object_info 里没有它，跳过 schema 核对`);
        continue;
      }
      fails.push(`${f}: 类名 ${n.type} 在 KS 上不存在（节点 ${n.id}）`);
      continue;
    }
    const req = def.input?.required || {};
    const opt = def.input?.optional || {};
    const wv = n.widgets_values || [];
    // 期望的 widget 序列：required 里非连线、非"纯连线类型"的项 + optional 里的非 forceInput 项
    const expect = [];
    const pushWidget = (name, spec) => {
      const t = spec[0];
      if (spec[1]?.forceInput) return;
      const isSocket = !Array.isArray(t) && !['STRING', 'INT', 'FLOAT', 'BOOLEAN', 'COMBO'].includes(t);
      if (isSocket) return;                       // MODEL/VAE/… 一律是连线槽，不是 widget
      expect.push({ name, t, spec: spec[1] || {} });
    };
    for (const [k, v] of Object.entries(req)) if (!linkedIn.has(`${n.id}::${k}`)) pushWidget(k, v);
    for (const [k, v] of Object.entries(opt)) if (!linkedIn.has(`${n.id}::${k}`)) pushWidget(k, v);

    if (expect.length !== wv.length) {
      // 前端会往 widgets_values 里塞 schema 没有的伪 widget（如 seed 旁的 control_after_generate、
      // SaveVideo 的格式项）。数量对不上时不硬判位置，改用按名字核对。
      const named = n.widgets_values_named;
      if (!named) {
        fails.push(`${f}: ${n.type}(#${n.id}) widget 数量对不上且没有 widgets_values_named —— schema 期望 ${expect.length} 个 [${expect.map(e => e.name).join(',')}], 文件里 ${wv.length} 个`);
        continue;
      }
      warns.push(`${f}: ${n.type}(#${n.id}) 位置式 widget 数 ${wv.length} ≠ schema ${expect.length}，按名字核对`);
      const known = new Set([...Object.keys(req), ...Object.keys(opt), 'control_after_generate']);
      const stray = Object.keys(named).filter(k => !known.has(k));
      if (stray.length) warns.push(`${f}: ${n.type}(#${n.id}) 命名表里有 schema 之外的键：${stray.join(',')}`);
      const missing = expect.filter(e => !(e.name in named));
      if (missing.length) fails.push(`${f}: ${n.type}(#${n.id}) 命名表里缺 ${missing.map(m => m.name).join(',')}`);
      for (const e of expect) {
        if (e.name in named) checkValue(named[e.name], e, `${f}: ${n.type}(#${n.id}) ${e.name}`);
      }
      continue;
    }
    expect.forEach((e, i) => checkValue(wv[i], e, `${f}: ${n.type}(#${n.id}) 第 ${i + 1} 个 widget ${e.name}`));

    // 必需输入必须要么连线、要么有 widget
    for (const k of Object.keys(req)) {
      const spec = req[k][1] || {};
      if (req[k][0] === 'COMFY_AUTOGROW_V3' && (spec.template?.min ?? 1) === 0) {
        // 零槽合法的 autogrow 组（纯 t2i 就是这个形态）：不判缺，但必须点名提醒——本意是 i2i 却没连就是静默退化
        if (!linkedIn.has(`${n.id}::${k}`)) {
          warns.push(`${f}: ${n.type}(#${n.id}) 的 autogrow 组 ${k} 一个槽都没连（=该节点按纯 t2i 走；若本意是吃参考图，这就是铁律16 的静默退化）`);
          continue;
        }
      }
      if (!linkedIn.has(`${n.id}::${k}`) && !expect.some(e => e.name === k)) {
        fails.push(`${f}: ${n.type}(#${n.id}) 必需输入 ${k} 既没连线也没 widget`);
      }
    }
    // 连线的槽必须真在 node.inputs 里且类型与源输出一致
    for (const L of wf.links) {
      const [, a, ai, b, bi] = L;
      if (byId[b]?.id !== b) continue;
      const srcOut = byId[a]?.outputs[ai], dstIn = byId[b]?.inputs[bi];
      if (srcOut && dstIn && srcOut.type !== dstIn.type && srcOut.type !== '*' && dstIn.type !== '*') warns.push(`${f}: ${byId[a].type}.${srcOut.name}(${srcOut.type}) → ${byId[b].type}.${dstIn.name}(${dstIn.type}) 类型不一致`);
    }
  }
  console.log(`· ${path.basename(f)}：${wf.nodes.length} 节点 / ${wf.links.length} 连线 已核`);
}

if (warns.length) { console.log('\n提示（不拦）:'); [...new Set(warns)].slice(0, 12).forEach(w => console.log('  ! ' + w)); }
if (fails.length) { console.log('\n✗ 拦下:'); [...new Set(fails)].forEach(x => console.log('  ✗ ' + x)); process.exit(1); }
console.log('\n✓ 逐节点对过 KS 的 object_info：类名、必需输入落点、widget 数量与顺序、取值域全部合规');
