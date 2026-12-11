// 承接图（UI-R8，10-28 用户令：「某段承接了上段，上段打回的话下段需要一起打回，标识出来承接段」）
// 单独成模块的原因：workbench_server.mjs 一 import 就起监听，方向用例没法直接调里面的函数；
// 这里只放纯函数，服务端与 shots/_test_cascade.mjs 共用同一实现（口径分叉=以后所有级联判词作废）。
//
// 数据源口径（重要）：只认「在版那一发的载荷」，不认段表 cont 字段那段散文。
//   段表 cont 写的是设计意图；EP2 本集实际装配被 --nocont 全改成硬切，拿意图做级联会把根本没 pin 的段错打成下游。
//   在版 = preview/ep<N>/manifest.json 里 segs[SEG][stage].run_tag（=页面上正在放的那一发），
//   它指向 runs.json 的那条记录里有 cont（重叠帧数）、nocont（本批被摘承接的段键）、segs[]（段序）。
//   ⇒ prev = 同一次提交里排在本段前面的那段，且本段没被摘、cont>0、不是段 0。

// map[SEG] = { prev, cont, run_tag, in_batch_index, source }
export function buildContinuity({ runs, preview, segments, ep }) {
  const out = {};
  const pool = runs || [];
  // 跨集隔离（10-28 首跑就抓到）：runs.json 两集共用而段键同名（EP1/EP2 都有 SEG-1…），
  // 不过滤的话 EP1 的兜底会命中 EP2 那一批 ⇒ 整张承接图错。认 run_tag 前缀 ep<N>_，其次认 file 里的 _EP<N>_。
  const sameEp = r => !ep || (typeof r.ep === 'number' ? r.ep === ep
    : r.run_tag ? String(r.run_tag).startsWith('ep' + ep + '_')
      : r.file ? String(r.file).includes('_EP' + ep + '_') : false);
  const cand = pool.filter(sameEp);
  for (const s of segments || []) {
    const key = s.key;
    let tag = null, source = null;
    for (const stage of ['first_pass', 'refine']) {
      const t = ((((preview || {}).segs || {})[key] || {})[stage] || {}).run_tag;
      if (t) { tag = t; source = 'preview:' + stage; break; }
    }
    let e = tag ? cand.find(r => r.run_tag === tag) : null;
    if (!e) {   // 清单没拉回这一段（或老批没写 run_tag）⇒ 退到本集台账里最后一条含该段的记录
      e = [...cand].reverse().find(r => Array.isArray(r.segs) && r.segs.some(x => x.key === key));
      source = e ? 'runs:latest' : null;
    }
    if (!e || !Array.isArray(e.segs)) continue;
    const i = e.segs.findIndex(x => x.key === key);
    const pinned = (e.cont || 0) > 0 && i > 0 && !(Array.isArray(e.nocont) && e.nocont.includes(key));
    out[key] = { prev: pinned ? e.segs[i - 1].key : null, cont: e.cont || 0, run_tag: e.run_tag || null, in_batch_index: i, source };
  }
  return out;
}

// 传递闭包：X pin P ⇒ 打回 P 级联到 X；Y 再 pin X 也一起（承接链上任何一环坏，下游全坏）。
export function downstreamOf(map, seg) {
  const kids = {};
  for (const [k, v] of Object.entries(map || {})) if (v.prev) (kids[v.prev] = kids[v.prev] || []).push(k);
  const seen = [], stack = [seg];
  while (stack.length) {
    const cur = stack.pop();
    for (const k of (kids[cur] || [])) if (!seen.includes(k)) { seen.push(k); stack.push(k); }
  }
  return seen;
}
