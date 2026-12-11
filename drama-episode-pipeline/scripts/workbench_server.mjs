// 工作台服务（UI-R1，10-25）：decision_server.mjs 的继任者。
// 用法：node shots/workbench_server.mjs   （监听 127.0.0.1:43117）
// 与旧版的三处口径差（用户裁决：UI 走 API 交互，不要"导出决定文件再放回来"）：
//   1) /decision 语义升级为**合并式**：POST 只动"这次明确提交"的键，没提交的键原样保留（旧版会把没提交的键判成换选而解锁+rev+1，属隐患）；
//      键名允许 A01 / S07 / A01B 这类派生键（旧版正则把 EP2 新资产全拒了）。
//   2) 新增 /api/state 聚合读、/api/qc 三账回填、/api/story 台账追加——全部 fail-closed 校验 + .part 原子写 + 日志。
//   3) GET / 指向 工作台.html（R2 壳）；静态服务整棵目录不变，旧页（资产管理.html 等）照常可用。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { buildOutline } from './build_outline.mjs';
import { buildContinuity, downstreamOf } from './continuity.mjs';

const ROOT = 'D:/comfyui/数字一鸣';
const DEC = path.join(ROOT, '定妆决定.json');
const RUNS = path.join(ROOT, 'shots', 'runs.json');
const STORY = path.join(ROOT, 'shots', 'story_state.json');
const VERDICTS = path.join(ROOT, 'shots', 'verdicts.json');
const LOG = path.join(ROOT, 'shots', 'workbench_server.log');
const PORT = 43117;
const EPS = [1, 2, 3];   // 已开工作集的集号白名单（EP3 起从写死 1/2 改成这张表；新集开工在这里加一个数）
const epErr = v => `ep 只认 ${EPS.join('/')}，收到 "${v}"`;

const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.flac': 'audio/flac', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.css': 'text/css', '.js': 'text/javascript' };

function send(res, code, type, body, extra = {}) {
  res.writeHead(code, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(body);
}
function readJson(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } }
function atomicWrite(p, obj) { const tmp = p + '.part'; fs.writeFileSync(tmp, JSON.stringify(obj, null, p === DEC ? 1 : 2)); fs.renameSync(tmp, p); }
function logLine(s) { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + s + '\n'); }

// —— /decision（合并式 + A2 锁账）——
const KEY_RE = /^[A-Z]\d{2}[A-Z]?$/;   // A01 / S07 / A01B（EP2 派生键）
function handleDecision(o) {
  if (!o || typeof o !== 'object' || typeof o.confirm !== 'object' || o.confirm === null) throw new Error('缺 confirm 对象');
  for (const [k, v] of Object.entries(o.confirm)) {
    if (!KEY_RE.test(k)) throw new Error('confirm 键名异常: ' + k);
    if (!Number.isInteger(v) || v < 1) throw new Error('confirm 值必须是 ≥1 的整数: ' + k + '=' + v);
  }
  if (o.reroll && typeof o.reroll !== 'object') throw new Error('reroll 必须是对象');
  if (o.lock && typeof o.lock !== 'object') throw new Error('lock 必须是对象');
  const old = readJson(DEC, {});
  const confirm = { ...(old.confirm || {}), ...o.confirm };          // 没提交的键原样保留
  // reroll/ratings 是"整页状态"：本次提交给了就以它为准（旧客户端每次都发全量，清空=不再挂重抽）；没给则保留旧值。
  const reroll = o.reroll ?? (old.reroll || {});
  const locked = { ...(old.locked || {}) }, rev = { ...(old.rev || {}) };
  for (const k of Object.keys(o.confirm)) {                          // 只结算这次动过的键
    const isNew = !(k in (old.confirm || {}));
    const changed = !isNew && old.confirm[k] !== o.confirm[k];
    locked[k] = isNew || changed ? false : !!locked[k];
    rev[k] = isNew ? 1 : (rev[k] || 1) + (changed ? 1 : 0);
  }
  // lock 结算放在 confirm 之后：上锁=定妆确认后的独立动作（页面"锁定"按钮），要求该键已有 confirm；
  // 解锁显式走 lock:false，按 A2 口径 rev+1（"要动先解锁+rev+1"）。
  for (const [k, v] of Object.entries(o.lock || {})) {
    if (!KEY_RE.test(k)) throw new Error('lock 键名异常: ' + k);
    if (typeof v !== 'boolean') throw new Error('lock 值必须是 true/false: ' + k + '=' + v);
    if (!(k in confirm)) throw new Error(`lock ${k} 但 confirm 里没有它（先定妆再上锁）`);
    if (v === true) { locked[k] = true; }
    else { if (locked[k]) rev[k] = (rev[k] || 1) + 1; locked[k] = false; }
  }
  const out = { at: o.at || new Date().toISOString(), confirm, reroll, ...(o.ratings ? { ratings: o.ratings } : (old.ratings ? { ratings: old.ratings } : {})), locked, rev, ...(old._规矩 ? { _规矩: old._规矩 } : {}) };
  atomicWrite(DEC, out);
  logLine('POST confirm=[' + Object.entries(o.confirm).map(([k, v]) => k + ':' + v).join(',') + '] reroll=[' + Object.keys(o.reroll || {}).join(',') + ']' + (o.lock ? ' lock=[' + Object.entries(o.lock).map(([k, v]) => k + ':' + v).join(',') + ']' : ''));
  return out;
}

// —— /api/qc：runs.json 三账回填（对齐 build_director --qc/--accept 的口径：run 级 qc_status/accepted_ranges）——
function handleQc(o) {
  if (!Array.isArray(o) === false && !o) throw new Error('空体');
  const qc = o.qc;
  if (!['待验', 'passed', 'failed', '弃用'].includes(qc)) throw new Error(`qc 只认 待验/passed/failed/弃用，收到 "${qc}"`);
  const runs = readJson(RUNS, null);
  if (!Array.isArray(runs)) throw new Error('runs.json 不在或不是数组');
  let e;
  if (o.run_tag) e = runs.find(r => r.run_tag === o.run_tag);
  else if (o.file) e = [...runs].reverse().find(r => r.file === o.file);
  else e = runs[runs.length - 1];
  if (!e) throw new Error('找不到目标 run（run_tag/file 没对上）');
  const totalSec = (e.total_frames || 0) / (e.fps || 24);
  let ranges = null;
  if (o.accept != null && o.accept !== '') {
    ranges = String(o.accept);
    for (const tok of ranges.split(',')) {
      const m = tok.trim().match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/);
      if (!m) throw new Error(`accept 里「${tok}」不是 <起>-<止> 秒区间`);
      const a = Number(m[1]), b = Number(m[2]);
      if (b <= a) throw new Error(`accept 里「${tok}」止≤起`);
      if (b > totalSec + 0.001) throw new Error(`accept 里「${tok}」超出本跑总时长 ${totalSec.toFixed(2)}s`);
    }
  }
  e.qc_status = qc;
  if (ranges != null) e.accepted_ranges = ranges;
  e.qc_at = new Date().toISOString();
  atomicWrite(RUNS, runs);
  logLine(`QC run=${e.run_tag || e.file} qc=${qc} accept=${ranges ?? '—'}`);
  return { ok: true, run: e.run_tag || e.file, qc_status: qc, accepted_ranges: e.accepted_ranges ?? null };
}

// —— 承接图（UI-R8，10-28 用户令）：算法在 shots/continuity.mjs（纯函数，方向用例共用同一实现）——
// 这里只做"读盘喂参数"：在版=preview 清单里的 run_tag 指向的那一发，兜底 runs.json 最后一条含该段的记录。
function continuityMap(ep) {
  return buildContinuity({
    ep,   // 跨集隔离必传：runs.json 两集共用、段键同名，不传 EP1 的兜底会命中 EP2 那一批（10-28 首跑抓到）
    runs: readJson(RUNS, []) || [],
    preview: readJson(path.join(ROOT, 'preview', 'ep' + ep, 'manifest.json'), null),
    segments: (readJson(path.join(ROOT, `shots/EP${ep}.json`), {}) || {}).segments || [],
  });
}

// —— /api/verdict：段级验片判定（UI-R5，10-27）——
// 为什么单独一个文件而不塞进 runs.json：runs 是「一次提交」的账，一段场往往三四段一起交，
// 用户在页面上点是「SEG-5 这一段的这一采」过没过，粒度是段。runs.json 的 qc_status 仍归 agent 回填（跑级）。
// 口径：first_pass=passed 是二采的出场闸（build_director 会读这份文件拒交），所以这里必须 fail-closed：
//   段键要在 EP<n>.json 的 segments 里真存在、stage/status 只认枚举值、驳回必须带意见（否则 agent 无从改提示词）。
function handleVerdict(o) {
  const ep = Number(o.ep);
  if (!EPS.includes(ep)) throw new Error(epErr(o.ep));
  const seg = String(o.seg || '');
  if (!/^SEG-[0-9A-Z]+$/.test(seg)) throw new Error(`seg 要写成 SEG-4 / SEG-4B 这种键，收到 "${seg}"`);
  const stage = String(o.stage || '');
  if (!['first_pass', 'refine'].includes(stage)) throw new Error(`stage 只认 first_pass/refine，收到 "${stage}"`);
  const status = String(o.status || '');
  if (!['待审', 'passed', 'rejected'].includes(status)) throw new Error(`status 只认 待审/passed/rejected，收到 "${status}"`);
  const note = String(o.note || '').trim();
  if (status === 'rejected' && !note) throw new Error('驳回必须写意见（哪一帧、什么毛病、要改成什么），否则重抽没有方向');
  const epj = readJson(path.join(ROOT, `shots/EP${ep}.json`), null);
  if (!epj || !Array.isArray(epj.segments)) throw new Error(`shots/EP${ep}.json 读不到，段键无法对账`);
  if (!epj.segments.some(s => s.key === seg)) throw new Error(`EP${ep}.json 里没有段 ${seg}（段表是唯一事实源，拒写）`);
  const v = readJson(VERDICTS, {});
  const bucket = `ep${ep}`;
  v[bucket] = v[bucket] || {};
  v[bucket][seg] = v[bucket][seg] || {};
  // ...prev 必须带上：agent_check（UI-R7 送审前置闸的账）是旁挂字段，用户点判定不许把它抹掉。
  const prev = v[bucket][seg][stage] || {};
  v[bucket][seg][stage] = {
    ...prev,
    status, note, at: new Date().toISOString(),
    run_tag: o.run_tag != null ? String(o.run_tag) : (prev.run_tag ?? null),
    history: [...(prev.history || []), { status: prev.status ?? null, at: prev.at ?? null, note: prev.note ?? null }].slice(-8),
  };
  atomicWrite(VERDICTS, v);
  // —— 级联打回（UI-R8，10-28 用户令）：这段承接的上游被驳回 ⇒ 下游跟着一起驳回 ——
  // 依据是机制不是审美：pin 段搬的是上游的尾帧像素 + 末秒音频，上游重做后下游那一片"承接"的就是作废素材，
  // 留着 passed 只会让二采闸放行一条已经坏掉的链。级联写的是 status，但带 cascade_from 与 origin 意见，
  // 页面上与"你亲手驳回"分色显示，你要恢复就在下游那张卡重新点通过（history 里两笔都在）。
  let cascaded = [];
  if (status === 'rejected' && o.cascade !== false) {
    const cm = continuityMap(ep);
    for (const t of downstreamOf(cm, seg)) {
      v[bucket] = v[bucket] || {};
      const prevT = (v[bucket][t] || {})[stage] || {};
      if (prevT.cascade_from === seg && prevT.status === 'rejected') continue;   // 同一条链重复点不叠历史
      v[bucket][t] = v[bucket][t] || {};
      v[bucket][t][stage] = {
        ...prevT,
        status: 'rejected',
        note: `级联打回：上游 ${seg} 被你驳回（${note.slice(0, 60)}）。本段 pin 了 ${cm[t].prev}（重叠 ${cm[t].cont} 帧），上游重做后这段必须跟着重做。`,
        at: new Date().toISOString(),
        run_tag: prevT.run_tag ?? null,
        cascade_from: seg,
        history: [...(prevT.history || []), { status: prevT.status ?? null, at: prevT.at ?? null, note: prevT.note ?? null }].slice(-8),
      };
      cascaded.push(t);
    }
    if (cascaded.length) atomicWrite(VERDICTS, v);
  }
  logLine(`VERDICT ep${ep} ${seg} ${stage}=${status}` + (note ? ` 意见「${note.slice(0, 60)}」` : '')
    + (cascaded.length ? ` 级联打回=[${cascaded.join(',')}]` : ''));
  return { ok: true, ep, seg, stage, status, note, cascaded, continuity: continuityMap(ep)[seg] || null };
}

// —— /api/agentcheck：agent 自验结论（UI-R7，10-27 用户令「1 采的视频都要先你验过没问题才进入我审」）——
// 这不是判定：用户的 通过/驳回 仍只由页面写 status（铁律18，agent 绝不写）。这里写的是旁挂的 agent_check，
// 页面拿它当"送审前置闸"——agent_check.status!=='passed' 的段不露通过/驳回按钮，不进用户审队列。
// fail-closed 三条：① 枚举/意见/证据非空；② 验的必须是页面上真能看到的那一发（run_tag 与 preview manifest 的在版一致）；
// ③ 换了一发（run_tag 变）就把用户在这一档的旧判定作废回 待审，防止"旧片的通过"跟着新片走。
function handleAgentCheck(o) {
  const ep = Number(o.ep);
  if (!EPS.includes(ep)) throw new Error(epErr(o.ep));
  const seg = String(o.seg || '');
  if (!/^SEG-[0-9A-Z]+$/.test(seg)) throw new Error(`seg 要写成 SEG-4 / SEG-4B 这种键，收到 "${seg}"`);
  const stage = String(o.stage || '');
  if (!['first_pass', 'refine'].includes(stage)) throw new Error(`stage 只认 first_pass/refine，收到 "${stage}"`);
  const status = String(o.status || '');
  if (!['验片中', 'passed', 'failed'].includes(status)) throw new Error(`status 只认 验片中/passed/failed，收到 "${status}"`);
  const note = String(o.note || '').trim();
  if (!note) throw new Error('agent 自验必须写依据（看了哪几帧、哪把尺子读数多少、结论是什么），不许只给过/不过');
  const evidence = o.evidence == null ? [] : o.evidence;
  if (!Array.isArray(evidence)) throw new Error('evidence 要是字符串数组（证据帧路径 / 尺子读数）');
  if (status === 'passed' && !evidence.length) throw new Error('判「验过」必须给证据（evidence 非空），否则闸等于没闸');
  const run_tag = String(o.run_tag || '').trim();
  if (!run_tag) throw new Error('run_tag 必填：写清算的是哪一发的产物');
  const epj = readJson(path.join(ROOT, `shots/EP${ep}.json`), null);
  if (!epj || !Array.isArray(epj.segments)) throw new Error(`shots/EP${ep}.json 读不到，段键无法对账`);
  if (!epj.segments.some(s => s.key === seg)) throw new Error(`EP${ep}.json 里没有段 ${seg}（段表是唯一事实源，拒写）`);
  const pvm = readJson(path.join(ROOT, 'preview', `ep${ep}`, 'manifest.json'), {});
  const m = ((pvm.segs || {})[seg] || {})[stage];
  if (!m) throw new Error(`preview/ep${ep}/manifest.json 里没有 ${seg} 的 ${stage} 在版片——用户页面上看不到这一档，先跑拉片器再验`);
  if (m.run_tag && m.run_tag !== run_tag) throw new Error(`验的不是在版：manifest 里 ${seg}/${stage} run_tag=${m.run_tag}，这条交的是 ${run_tag}。要么重拉片让两者对齐，要么改验在版那一发`);
  const v = readJson(VERDICTS, {});
  const bucket = `ep${ep}`;
  v[bucket] = v[bucket] || {};
  v[bucket][seg] = v[bucket][seg] || {};
  const prev = v[bucket][seg][stage] || {};
  const ac = {
    status, note, evidence, run_tag, at: new Date().toISOString(),
    history: [...((prev.agent_check || {}).history || []), { status: (prev.agent_check || {}).status ?? null, at: (prev.agent_check || {}).at ?? null, run_tag: (prev.agent_check || {}).run_tag ?? null }].slice(-8),
  };
  const out = { ...prev, agent_check: ac };
  let voided = false;
  if (prev.run_tag && prev.status && prev.status !== '待审' && prev.run_tag !== run_tag) {
    out.history = [...(prev.history || []), { status: prev.status, at: prev.at ?? null, note: prev.note ?? null }].slice(-8);
    out.status = '待审'; out.note = ''; out.at = new Date().toISOString(); out.run_tag = run_tag;
    voided = true;
  }
  v[bucket][seg][stage] = out;
  atomicWrite(VERDICTS, v);
  logLine(`AGENTCHECK ep${ep} ${seg} ${stage}=${status} run=${run_tag} 证据${evidence.length}条` + (voided ? '（换发→用户旧判定作废回待审）' : ''));
  return { ok: true, ep, seg, stage, agent_check: ac, user_status: out.status, user_verdict_voided: voided };
}

// —— /api/story：台账追加（只增不删；过期用 valid_to 标，不许删条目）——
function handleStory(o) {
  const st = readJson(STORY, null);
  if (!st || !Array.isArray(st.entries)) throw new Error('story_state.json 结构异常');
  const e = o.entry;
  if (!e || typeof e !== 'object') throw new Error('缺 entry 对象');
  for (const f of ['id', 'subject', 'state', 'valid_from']) {
    if (typeof e[f] !== 'string' || !e[f].trim()) throw new Error(`entry.${f} 必填非空字符串`);
  }
  if (st.entries.some(x => x.id === e.id)) throw new Error('entry.id 已存在（台账只增不删，改状态请新增修订条目或写 valid_to）');
  if (e.valid_to != null && typeof e.valid_to !== 'string') throw new Error('valid_to 要字符串或省略');
  if (e.audience_knows_from != null && typeof e.audience_knows_from !== 'string') throw new Error('audience_knows_from 要字符串或省略');
  st.entries.push({ ...e, source: e.source || '大纲', added_at: new Date().toISOString() });
  atomicWrite(STORY, st);
  logLine('STORY + ' + e.id + ' (' + e.subject + ')');
  return { ok: true, count: st.entries.length };
}

// —— /api/outline：大纲提炼视图（唯一事实源仍是 md；JSON 只是展示层，重提炼失败就报错误不展旧账）——
function outlineGet(ep, force) {
  const md = path.join(ROOT, `EP${ep}_大纲.md`);
  const dst = path.join(ROOT, 'shots', `EP${ep}_outline.json`);
  const need = force || !fs.existsSync(dst) || fs.existsSync(md) && fs.statSync(md).mtimeMs > fs.statSync(dst).mtimeMs;
  if (need) {
    try { buildOutline(ep); logLine(`OUTLINE rebuild ep=${ep} force=${!!force}`); }
    catch (e) {
      logLine('REJECT /api/outline ' + String(e.message || e));
      if (!fs.existsSync(dst)) throw e;                       // 从没提炼成功过 → 硬失败
      const stale = JSON.parse(fs.readFileSync(dst, 'utf8'));
      stale._重提炼失败 = String(e.message || e);
      return { json: stale, code: 200 };                     // 有旧账 → 带着红字警告展旧账
    }
  }
  return { json: JSON.parse(fs.readFileSync(dst, 'utf8')), code: 200 };
}

// —— 段表/提示词填充度（阶段条 S2/S3 徽章用真实磁盘状态，别再硬编码）——
function segState(ep) {
  const j = readJson(path.join(ROOT, 'shots', `EP${ep}.json`), null);
  if (!j || !Array.isArray(j.segments)) return { exists: false, segs: 0, filled: 0, shots: 0 };
  const filled = j.segments.filter(s => Object.values(s.sections || {}).some(v => v
    && ((Array.isArray(v.cn) && v.cn.join('').trim().length > 20) || (typeof v === 'string' && v.trim().length > 20)))).length;
  return { exists: true, segs: j.segments.length, filled, shots: (j.shots || []).length };
}

// —— /api/segcn：段表六段式·中文面行内编辑（UI-R4 #129，10-26）——
// 口径：中文面=唯一编辑入口；只动 sections[sec].cn[idx]；行数不许增删（中英逐行对齐=闸2，加/删行属结构变更找 agent）；
//       空行拒（没内容写 N/A）；英文面一律不碰——改完由闸13 拦"英文没跟上"，agent 订 en 后复跑 check。
const SEC6 = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
const SEG_RE = /^SEG-\d+[A-Z]?$/;
function handleSegCn(o) {
  const ep = o.ep == null ? 2 : Number(o.ep);
  if (!EPS.includes(ep)) throw new Error(epErr(o.ep));
  if (!SEG_RE.test(String(o.key || ''))) throw new Error('key 必须是段键（SEG-N / SEG-NB）');
  if (!o.sections || typeof o.sections !== 'object' || Array.isArray(o.sections)) throw new Error('缺 sections 对象');
  const file = path.join(ROOT, 'shots', `EP${ep}.json`);
  const J = readJson(file, null);
  if (!J || !Array.isArray(J.segments)) throw new Error(`EP${ep}.json 不在或结构异常`);
  const seg = J.segments.find(s => s.key === o.key);
  if (!seg) throw new Error(`EP${ep} 段表里没有 ${o.key}`);
  const diffs = [];
  for (const [sec, lines] of Object.entries(o.sections)) {
    if (!SEC6.includes(sec)) throw new Error('未知六段键: ' + sec);
    if (!Array.isArray(lines)) throw new Error(`${sec} 要字符串数组（按行号提交请给 {idx:text}？本页发数组）`);
    const cur = (seg.sections || {})[sec] || {};
    const oldCn = Array.isArray(cur.cn) ? cur.cn : [];
    if (!oldCn.length) throw new Error(`${sec}：本段中文面还是空——首填属 S3 写作，走 agent，不走本页行内编辑`);
    if (lines.length !== oldCn.length) throw new Error(`${sec}：行数变了（盘上 ${oldCn.length} → 提交 ${lines.length}）。中英逐行对齐（闸2），加行/删行交给我手工改结构。`);
    if (Array.isArray(cur.en) && cur.en.length && lines.length !== cur.en.length) throw new Error(`${sec}：中文行数与英文 (${cur.en.length}) 不对齐`);
    lines.forEach((t, i) => {
      if (typeof t !== 'string') throw new Error(`${sec} 第${i + 1}行：不是字符串`);
      if (!t.trim()) throw new Error(`${sec} 第${i + 1}行：改成空行了，六段结构不许留空（没内容写 N/A）`);
      if (t !== oldCn[i]) diffs.push({ sec, i, from: oldCn[i], to: t });
    });
  }
  if (!diffs.length) return { ok: true, changed: 0, key: o.key };
  seg.sections = seg.sections || {};
  for (const d of diffs) seg.sections[d.sec].cn[d.i] = d.to;
  // EP2.json 盘上口径=2 空格缩进+末尾换行（apply_cn 同款），不复用 atomicWrite 的无换行格式，避免整文件重排
  { const tmp = file + '.part'; fs.writeFileSync(tmp, JSON.stringify(J, null, 2) + '\n'); fs.renameSync(tmp, file); }
  logLine(`SEGCN ep=${ep} ${o.key} ` + diffs.map(d => `${d.sec}#${d.i + 1}`).join(',') + ' at=' + (o.at || ''));
  return { ok: true, changed: diffs.length, key: o.key, lines: diffs.map(d => `${d.sec} 第${d.i + 1}行`) };
}

// UI-R10（10-29 用户令"工作台支持上传图片"）：他把参考图直接丢进页面，落 参考/upload/，我按返回的路径读图反推提示词。
// 三道闸：只认 png/jpeg/webp 的**魔数**（改扩展名不算）、单文件 ≤24MB、文件名剥路径与非法字符；写盘 .part→原子改名。
const UPDIR = path.join(ROOT, '参考', 'upload');
function imgDims(buf, isPng) {
  try {
    if (isPng) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    let i = 2;
    while (i < buf.length - 9) {
      const mk = buf.readUInt16BE(i); i += 2;
      const len = buf.readUInt16BE(i);
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
      i += len;
    }
  } catch (e) { }
  return [null, null];
}
function handleUpload(o) {
  const raw = String(o.data || '').trim();
  const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!m) throw new Error('只收 data:image/(png|jpeg|webp);base64 的内容');
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) throw new Error('空文件');
  if (buf.length > 24e6) throw new Error(`太大 ${(buf.length / 1e6).toFixed(1)}MB（上限 24MB）`);
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp = buf.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!isPng && !isJpg && !isWebp) throw new Error('文件头不是 png/jpeg/webp（只改扩展名没用）');
  const ext = isPng ? '.png' : isJpg ? '.jpg' : '.webp';
  const stem = String(o.name || 'clip').replace(/\.[a-z0-9]+$/i, '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '').slice(-60) || 'clip';
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  fs.mkdirSync(UPDIR, { recursive: true });
  let file = path.join(UPDIR, `${stamp}_${stem}${ext}`), n = 2;
  while (fs.existsSync(file)) file = path.join(UPDIR, `${stamp}_${stem}_${n++}${ext}`);
  const tmp = file + '.part';
  fs.writeFileSync(tmp, buf); fs.renameSync(tmp, file);
  const [w, h] = imgDims(buf, isPng);
  logLine(`UPLOAD ${path.relative(ROOT, file)} ${(buf.length / 1e6).toFixed(1)}MB ${w || '?'}x${h || '?'}`);
  return { ok: true, path: path.relative(ROOT, file).replace(/\\/g, '/'), bytes: buf.length, w, h };
}
function uploadsList() {
  let fs_ = [];
  try { fs_ = fs.readdirSync(UPDIR); } catch (e) { return { ok: true, items: [] }; }
  return {
    ok: true, items: fs_.filter(f => /\.(png|jpe?g|webp)$/i.test(f)).map(f => {
      const st = fs.statSync(path.join(UPDIR, f));
      return { name: f, path: ('参考/upload/' + f).split('/').join('/'), bytes: st.size, mtime: st.mtimeMs };
    }).sort((a, b) => b.mtime - a.mtime).slice(0, 60),
  };
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'OPTIONS') return send(res, 204, 'text/plain', '');

  if (u.pathname === '/decision') {
    if (req.method === 'GET') {
      try { return send(res, 200, MIME['.json'], fs.readFileSync(DEC)); }
      catch { return send(res, 404, 'text/plain; charset=utf-8', '还没有 定妆决定.json'); }
    }
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try { return send(res, 200, MIME['.json'], JSON.stringify(handleDecision(JSON.parse(body)))); }
      catch (e) { logLine('REJECT /decision ' + String(e.message || e)); return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) })); }
    });
    return;
  }

  if (u.pathname === '/api/state' && req.method === 'GET') {
    const mans = {};
    for (const e of EPS) mans['ep' + e] = readJson(path.join(ROOT, 'assets', `ep${e}_manifest.json`), { assets: {} });
    // 聚合瘦身：manifest 只回计数与状态，图列表前端另走静态 GET /assets/...
    const slim = (m) => Object.fromEntries(Object.entries(m.assets || {}).map(([k, s]) => [k, { cn: s.cn, kind: s.kind, status: s.status, chosen: s.chosen, n: (s.images || []).length, last_seed: s.images?.[s.images.length - 1]?.seed ?? null, last_ts: s.images?.[s.images.length - 1]?.ts ?? null }]));
    const runs = readJson(RUNS, []);
    // 大纲状态简报（阶段条 S0 徽章用；EP3 起多集并存，10-28 把写死的 EP2 改成按集号读盘）
    const OUTL = {};
    for (const ep of [1, 2, 3, 4, 5, 6]) {
      const j = readJson(path.join(ROOT, 'shots', `EP${ep}_outline.json`), null);
      OUTL['ep' + ep] = j && j.header
        ? { exists: true, ver: (j.header.subtitle || '').replace(/^大纲\s*/, ''), title: j.header.title || '', beats: (j.acts || []).reduce((n, a) => n + (a.beats || []).length, 0), date: j.header.date || '' }
        : { exists: false, ver: '', title: '', beats: 0, date: '' };
    }
    return send(res, 200, MIME['.json'], JSON.stringify({
      ok: true, ts: new Date().toISOString(),
      decisions: readJson(DEC, {}),
      ...Object.fromEntries(EPS.map(e => ['ep' + e, slim(mans['ep' + e])])),
      runs_brief: runs.slice(-30).map(r => ({ run_tag: r.run_tag, file: r.file, at: r.at, chain: r.chain ?? null, qc_status: r.qc_status ?? null, accepted_ranges: r.accepted_ranges ?? null, seed: r.seed, segs: (r.segs || []).map(s => s.key) })),
      story: readJson(STORY, { entries: [] }),
      voices: readJson(path.join(ROOT, 'shots', 'voices.json'), {}),
      seg: Object.fromEntries(EPS.map(e => ['ep' + e, segState(e)])),
      outline: OUTL,
    }));
  }

  if (u.pathname === '/api/outline' && req.method === 'GET') {
    const ep = Number(u.searchParams.get('ep') || 2);
    try { return send(res, 200, MIME['.json'], JSON.stringify(outlineGet(ep, false).json)); }
    catch (e) { logLine('REJECT /api/outline ' + String(e.message || e)); return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) })); }
  }
  if (u.pathname === '/api/outline' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        const ep = Number((JSON.parse(body || '{}').ep) || 2);
        return send(res, 200, MIME['.json'], JSON.stringify({ ok: true, json: outlineGet(ep, true).json }));
      } catch (e) {
        logLine('REJECT /api/outline(force) ' + String(e.message || e));
        return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) }));
      }
    });
    return;
  }

  if (u.pathname === '/api/qc' || u.pathname === '/api/story') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        const o = JSON.parse(body);
        const out = u.pathname === '/api/qc' ? handleQc(o) : handleStory(o);
        return send(res, 200, MIME['.json'], JSON.stringify(out));
      } catch (e) {
        logLine('REJECT ' + u.pathname + ' ' + String(e.message || e));
        return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) }));
      }
    });
    return;
  }

  // UI-R10：参考图上传（10-29 用户令）。base64 后的体积上限给到 3.5e7（原图 ≤24MB），别的端点仍是 2e6。
  if (u.pathname === '/api/upload' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 3.5e7) { logLine('REJECT /api/upload 超体积上限'); req.destroy(); } });
    req.on('end', () => {
      try { return send(res, 200, MIME['.json'], JSON.stringify(handleUpload(JSON.parse(body)))); }
      catch (e) { logLine('REJECT /api/upload ' + String(e.message || e)); return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) })); }
    });
    return;
  }
  if (u.pathname === '/api/uploads' && req.method === 'GET') {
    try { return send(res, 200, MIME['.json'], JSON.stringify(uploadsList())); }
    catch (e) { return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) })); }
  }

  if (u.pathname === '/api/segcn' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        return send(res, 200, MIME['.json'], JSON.stringify(handleSegCn(JSON.parse(body))));
      } catch (e) {
        logLine('REJECT /api/segcn ' + String(e.message || e));
        return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) }));
      }
    });
    return;
  }

  if (u.pathname === '/api/verdict' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        return send(res, 200, MIME['.json'], JSON.stringify(handleVerdict(JSON.parse(body))));
      } catch (e) {
        logLine('REJECT /api/verdict ' + String(e.message || e));
        return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) }));
      }
    });
    return;
  }
  if (u.pathname === '/api/agentcheck' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        return send(res, 200, MIME['.json'], JSON.stringify(handleAgentCheck(JSON.parse(body))));
      } catch (e) {
        logLine('REJECT /api/agentcheck ' + String(e.message || e));
        return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: String(e.message || e) }));
      }
    });
    return;
  }
  if (u.pathname === '/api/verdict' && req.method === 'GET') {
    return send(res, 200, MIME['.json'], JSON.stringify(readJson(VERDICTS, {})));
  }
  // 承接图（UI-R8）：页面拿它给段卡挂"承接 ←SEG-x"标识，并算出驳回会级联到哪几段。
  // 级联闭包在服务端算好一起发下去（downstream 字段）——页面再实现一份=口径分叉，以后两边判词会打架。
  if (u.pathname === '/api/continuity' && req.method === 'GET') {
    const ep = Number(u.searchParams.get('ep') || 2);
    if (!EPS.includes(ep)) return send(res, 400, MIME['.json'], JSON.stringify({ ok: false, error: epErr(ep) }));
    const map = continuityMap(ep);
    for (const k of Object.keys(map)) map[k].downstream = downstreamOf(map, k);
    return send(res, 200, MIME['.json'], JSON.stringify({ ok: true, ep, map }));
  }

  if (req.method === 'GET') {
    let rel;
    try { rel = decodeURIComponent(u.pathname); } catch { return send(res, 400, 'text/plain', 'bad path'); }
    if (rel === '/') rel = '/工作台.html';
    const p = path.normalize(path.join(ROOT, rel));
    if (!p.startsWith(path.normalize(ROOT))) return send(res, 403, 'text/plain; charset=utf-8', 'forbidden');
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      const type = MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';
      // 视频拖动进度条要 Range（206）：浏览器对没有 Accept-Ranges 的 <video> 只能从头顺序读，
      // 整份 readFileSync 还会把 20MB mp4 灌进内存。媒体后缀一律走流式分支。
      const range = req.headers.range;
      const stat = fs.statSync(p);
      // 流式发文件必须自己关句柄：<video preload=metadata> 只读头部就 abort，pipe 默认不销毁源，
      // Windows 上这个残留读句柄会让拉片器的"原子改名覆盖"直接 EPERM（10-27 实测：SEG-3.mp4 改名被拒）。
      const pipeFile = (opts) => {
        const s = fs.createReadStream(p, opts);
        s.pipe(res);
        res.once('close', () => s.destroy());
        s.once('error', () => { try { res.destroy(); } catch (e) { } });
      };
      if (range && /^video\/|^audio\//.test(type)) {
        const m = String(range).match(/bytes=(\d*)-(\d*)/);
        const start = m && m[1] ? Number(m[1]) : 0;
        const end = m && m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
        if (start >= stat.size || end < start) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end();
        }
        res.writeHead(206, {
          'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'no-store',
        });
        return pipeFile({ start, end });
      }
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
      return pipeFile({});
    }
    return send(res, 404, 'text/plain; charset=utf-8', 'not found: ' + rel);
  }
  // 10-26：段表视图的存在性检查原来用 GET 整份拉 2-3MB 的 4K PNG 只为判断 200，页面首屏被拖成全黑。
  // HEAD 只回状态码不写正文，页面侧 fetch(method:'HEAD') 走这里。
  if (req.method === 'HEAD') {
    let rel2;
    try { rel2 = decodeURIComponent(u.pathname); } catch { return send(res, 400, 'text/plain', ''); }
    const p2 = path.normalize(path.join(ROOT, rel2));
    const ok = p2.startsWith(path.normalize(ROOT)) && fs.existsSync(p2) && fs.statSync(p2).isFile();
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    return res.end();
  }
  return send(res, 405, 'text/plain', 'method not allowed');
}).listen(PORT, '127.0.0.1', () => console.log('workbench server on http://127.0.0.1:' + PORT));
