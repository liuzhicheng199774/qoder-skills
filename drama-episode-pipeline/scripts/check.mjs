// 镜头层闸门 + 段载荷装配。
// 规则：提交单位是"段"（SEG-N = 导演台的一次任务），镜是段内的 [Shot N]；中文是唯一要改的东西，
// 英文是提交给导演台的载荷；本文件负责让两者不可能悄悄分家，并让"段怎么切"这件事可被机器复核。
// 用法：node check.mjs            → 跑全部闸，装配 payload/<段>.en.txt / <段>.cn.txt / <段>.submit.json，写 report.json
//       node check.mjs --stale    → 只报"中文改了、英文没跟上"的条目，不写文件（供你随手自查）
//       node check.mjs --ep1=路径 → 只验那份 JSON（闸的自检用），载荷写到它旁边的 payload_test/，不碰正式指纹
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadVoices, resolveAudio, renderList, rateBands, lineRate, anchorRate, simBands } from './voices.mjs';

const ROOT = 'D:/comfyui/数字一鸣';
const DIR = path.join(ROOT, 'shots');
const ARGV = process.argv.slice(2);
const EP1_ALT = (ARGV.find(a => a.startsWith('--ep1=')) || '').slice(6);
const EP1_PATH = EP1_ALT ? path.resolve(EP1_ALT) : path.join(DIR, 'EP1.json');
const OUT = EP1_ALT ? path.join(path.dirname(EP1_PATH), 'payload_test') : path.join(DIR, 'payload');
const J = JSON.parse(fs.readFileSync(EP1_PATH, 'utf8'));
const G = JSON.parse(fs.readFileSync(path.join(DIR, 'glossary.json'), 'utf8'));
// 音色（角色↔嗓子）的唯一依据：voices.json。段的 ref_audios 只登记 asset 键，路径与描述从这里解析。
// --voices= / --wf= 是给"闸要测方向"用的替身路径：临时改一份副本，看闸是不是真的红，不动正式文件。
const VOICES_ALT = (ARGV.find(a => a.startsWith('--voices=')) || '').slice(9);
const WF_ALT = (ARGV.find(a => a.startsWith('--wf=')) || '').slice(5);
let V;
try { V = loadVoices(VOICES_ALT || undefined); } catch (e) { console.error(`✗ voices.json 不成立：${e.message}`); process.exit(1); }
const STALE_ONLY = ARGV.includes('--stale');
const SECTIONS = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
const FPS = J.fps;

const fail = []; const warn = [];
const bad = (s, m) => fail.push(`${s}：${m}`);
const soft = (s, m) => warn.push(`${s}：${m}`);

// —— 帧数网格 17k+5（实测自 director/frame_align.py，UI 只向上吸附），上限 512 ——
function align(n) { for (let f = 5; ; f += 17) { if (f >= n) return f > 512 ? null : f; } }
function framesOf(dur) { return align(Math.round(dur * FPS)); }
const t2s = t => { const m = /^(\d\d):(\d\d)\.(\d\d\d)$/.exec(t || ''); return m ? Number(m[2]) + Number(m[3]) / 1000 : null; };
const s2t = s => `00:${String(Math.floor(s)).padStart(2, '0')}.${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`;

// —— 闸16 语速尺子（口径与出处逐条写在 voices.json 的 _语速 里，别在这儿另编一套数） ——
//   播音常规 240–350 音节/分钟 = 4.0–5.8 字/秒；漫剧转换规范=单句 ≤15 字、语速按 1.1–1.2 倍 ⇒ 上限 7.0 字/秒。
//   插件不替我们估时长（speech.py 官方 limitation 原文：Segment duration is not guessed by the planner; render_seconds stays explicit），
//   所以字数÷时长这条尺子只能自己立；立的数只在 voices.json._语速.bands 一处，读不到就抛（fail-closed）。
//   两张审阅页也读同一个 bands + 同一份 lineRate/anchorRate，所以页面上那行数字和闸里的判定不可能不一样。
const RATE = rateBands(V);
// 10-25 用户裁决：简短语气词（"嗯"类）不硬过语速闸——1–2 个开口单位物理上过不了 4.0 字/秒下限，
//   闸认出后 soft 标记放行，节奏交后期裁剪。判据：开口单位 ≤2 且整句只有语气字与标点。
const INTERJ = /^[嗯哦噢喔啊呵呃咦嘿咳哈呣唔啧哎呀喂呦嗨]+[。，、,.!?！？…—\s]*$/;
// 与插件同口径的"开口单位"：一个汉字=1、一串数字=1（"10 点"读作"十点"）、一个拉丁词=1。unitsOf 从 voices.mjs 来。

// —— 六段装配（段级） ——
function assemble(seg, lang) {
  const sec = seg.sections;
  const part = (name) => sec[name][lang].map(l => l.trim()).filter(Boolean);
  let out = '';
  out += 'subject_definitions:\n' + part('subject_definitions').join('\n') + '\n\n';
  out += 'summary: ' + part('summary').join(' ') + '\n\n';
  out += 'retention_analysis:\n' + part('retention_analysis').join('\n') + '\n\n';
  out += 'detailed_description: ' + part('detailed_description').join(' ') + '\n\n';
  out += 'overall_soundscape: ' + part('overall_soundscape').join(' ') + '\n\n';
  out += 'non_diegetic_music: ' + part('non_diegetic_music').join(' ');
  return out + '\n';
}

// —— 把描述段切成 [Shot N] 块（第 0 行是段级风格行，不属于任何镜） ——
function shotBlocks(seg, K) {
  const dd = seg.sections.detailed_description;
  if (!dd) return [];
  const out = []; const pre = [];
  dd.cn.forEach((l, i) => {
    const m = /^\[Shot (\d+)\](?: At (00:\d\d\.\d\d\d),)?/.exec(l);
    if (m) out.push({ n: Number(m[1]), at: m[2] || '00:00.000', i, cn: [l], en: [dd.en[i]], cnI: [i] });
    else if (out.length) { const b = out[out.length - 1]; b.cn.push(l); b.en.push(dd.en[i]); b.cnI.push(i); }
    else pre.push(i);
  });
  if (pre.length !== 1) bad(K, `描述段开头有 ${pre.length} 行段级风格行（应为 1 行：真人写实/电影感/定焦/真实光源那句），[Shot 1] 之前的行数必须中英一致且只有 1 行`);
  return out;
}
const stripShot = s => s.replace(/^\[Shot \d+\](?: At 00:\d\d\.\d\d\d,)?\s*/, '');
const fold = s => s.toLowerCase().replace(/\s+/g, ' ').trim();
const STATE_FROZEN_LINES = 3;   // 同机位状态块：机位行 / 光源行 / 镜片行，逐字冻结，状态词另起行


// —— 同步指纹 ——
const SYNC = EP1_ALT ? EP1_PATH + '.sync.json' : path.join(DIR, '.sync.json');
const prev = fs.existsSync(SYNC) ? JSON.parse(fs.readFileSync(SYNC, 'utf8')) : {};
const h = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
const nextSync = {};

const cnNeg = /(不得|不可|不应|不要|不许|不用|禁止|禁用|勿|别|没有任何|不存在|避免|防止|绝不)/g;
const enNeg = /\b(no|not|without|never|avoid|neither|none|absence)\b/gi;
const WHITELIST = ['别动，动了崩', '别接需求', '这个需求跟闹着玩似的'];

const shotBy = Object.fromEntries(J.shots.map(s => [s.key, s]));
const report = [];

for (const seg of J.segments) {
  const K = seg.key;
  const blocks = shotBlocks(seg, K);

  // 闸1 六段齐、顺序即载荷顺序
  for (const s of SECTIONS) {
    if (!seg.sections[s] || !Array.isArray(seg.sections[s].cn) || !Array.isArray(seg.sections[s].en)) bad(K, `缺段或结构错：${s}（要 cn/en 两个数组）`);
  }
  // 闸1b 成员镜必须都在、都只属于这一段、顺序与镜序一致
  const members = (seg.shots || []).map(k => shotBy[k]);
  if (members.some(s => !s)) bad(K, `segments.${K}.shots 里有镜头层不存在的键：${seg.shots.join(',')}`);
  for (const sm of members) {
    if (sm.kind === 'post') bad(K, `${sm.key} 是图层镜，不许挂进生成段`);
    if (sm.seg !== K) bad(K, `${sm.key} 自己说它在 ${sm.seg}，段里却把它列进来了`);
    if (sm.shot_in_seg !== seg.shots.indexOf(sm.key) + 1) bad(K, `${sm.key} 的 shot_in_seg=${sm.shot_in_seg} 与段内顺序（第 ${seg.shots.indexOf(sm.key) + 1} 个）不一致`);
  }
  if (blocks.length !== members.length) bad(K, `描述段里有 ${blocks.length} 个 [Shot N]，段声明的成员镜是 ${members.length} 个`);
  blocks.forEach((b, i) => { if (b.n !== i + 1) bad(K, `[Shot ${b.n}] 出现在第 ${i + 1} 位：镜序必须与 [Shot N] 编号一致（编号=时间轴顺序）`); });
  if (members.length > 2) soft(K, `一段 ${members.length} 镜，超过 house 规矩的 2 镜上限`);

  const enPay = assemble(seg, 'en');
  const cnPay = assemble(seg, 'cn');

  // 闸2 行数对齐（中文行 ↔ 英文行 一一对应，这是"只改中文"能落地的前提）
  for (const s of SECTIONS) {
    const b = seg.sections[s]; if (!b) continue;
    if (b.cn.length !== b.en.length) bad(K, `${s} 中英行数不等（cn ${b.cn.length} / en ${b.en.length}）→ 第 ${Math.min(b.cn.length, b.en.length) + 1} 行起没有对应译文`);
  }

  // 闸3 标签 / 镜号 / 时间码 / 台词 必须中英一致
  const grab = (re, txt) => { const a = []; let m; while ((m = re.exec(txt))) a.push(m[0]); return a.sort(); };
  const eqSet = (name, re) => {
    const a = [...new Set(grab(re, cnPay))].sort(), b = [...new Set(grab(re, enPay))].sort();
    if (a.join('|') !== b.join('|')) bad(K, `${name} 中英集合不同：中文有[${a.join(' ')}] 英文有[${b.join(' ')}]`);
  };
  eqSet('参考标签', /<(Subject|Picture|Video|Audio) \d+>/g);
  eqSet('说话人 ID', /\(S\d+(,\d+)?\)/g);
  eqSet('段内时间戳', /00:\d\d\.\d\d\d/g);
  eqSet('台词原文', /<d>\[[^\]]*\][^<]*<\/d>/g);
  // skill 的格式硬要求：[Shot 1] 不带时间码，[Shot N≥2] 必须紧跟 "At MM:SS.mmm"。只看描述段——retention 里也写 [Shot 2]，那里不带时间码才是对的
  for (const b of blocks) {
    if (b.n === 1 && /At 00:/.test(b.cn[0])) bad(K, '[Shot 1] 不该带时间码（skill：开场镜无时间码）');
    if (b.n > 1 && !(/^\[Shot \d+\] At 00:\d\d\.\d\d\d, /.test(b.cn[0]) && /^\[Shot \d+\] At 00:\d\d\.\d\d\d, /.test(b.en[0])))
      bad(K, `[Shot ${b.n}] 开头缺 "] At 00:SS.mmm, "（中英都要），切点必须写成这个形式`);
  }
  const firstOrder = (txt) => (txt.match(/<(Subject|Picture|Video|Audio) \d+>/g) || []).filter((v, i, a) => a.indexOf(v) === i);
  const fo = firstOrder(cnPay), fo2 = firstOrder(enPay);
  if (fo.join('|') !== fo2.join('|')) bad(K, `标签编号顺序中英不同：cn ${fo.join(' ')} / en ${fo2.join(' ')}`);
  const defined = new Set(firstOrder(seg.sections.subject_definitions.cn.join(' ')));
  for (const t of firstOrder(cnPay)) if (!defined.has(t)) bad(K, `标签 ${t} 在正文出现却没在 subject_definitions 里定义`);
  // 每段的 Picture 必须从 1 起连续（分段无记忆：编号在段内重开）
  const pics = [...new Set((seg.sections.subject_definitions.cn.join(' ').match(/<Picture \d+>/g) || []))].map(x => Number(/\d+/.exec(x)[0])).sort((a, b) => a - b);
  if (pics.length && (pics[0] !== 1 || pics.some((v, i) => v !== i + 1))) bad(K, `<Picture> 编号不是从 1 连续：${pics.join(',')}`);
  const usedPics = new Set((cnPay.match(/<Picture \d+>/g) || []));
  for (const r of seg.refs || []) { if (!usedPics.has(r.label)) bad(K, `${r.label} 在 refs 里挂了文件但正文没引用它（${r.file}）`); if (!/^\[?<?Picture/.test(r.label)) bad(K, `refs.label 形态错：${r.label}`); }

  // 闸4 台词逐字：对白表里的中文必须在 cn 与 en 里都逐字出现，且语言标记只能是 [Chinese]
  for (const d of seg.dialogue || []) {
    for (const [lang, pay] of [['中文', cnPay], ['英文', enPay]]) {
      if (!pay.includes(`<d>[Chinese] ${d.cn}</d>`)) bad(K, `对白表与正文对不上（${lang}段缺 <d>[Chinese] ${d.cn}</d>），${d.id} 那句改了台词要同步两处`);
    }
  }
  for (const m of enPay.matchAll(/<d>\[([^\]]*)\]/g)) {
    const inner = m[0];
    if (/[\u4e00-\u9fff]/.test(inner) && m[1] !== 'Chinese') bad(K, `中文台词的语言标记写成 [${m[1]}]，应为 [Chinese]`);
  }

  // 闸5 禁词：剧情合规（对白/字幕层）+ 提示词规范（英文载荷整体）
  for (const t of G['禁词条目']['对白禁词']) {
    for (const d of seg.dialogue || []) if (d.cn.includes(t)) bad(K, `台词里出现禁词「${t}」（公司的人不说这个，见设定 4.1）`);
    if (cnPay.includes('<d>[Chinese]') && cnPay.includes(t)) bad(K, `<d> 里出现禁词「${t}」`);
  }
  for (const t of (G['禁词条目']['数字员工台词禁词'] || [])) {
    for (const d of seg.dialogue || []) if (d.who.includes('男声') && d.cn.includes(t)) bad(K, `数字员工台词带语气词「${t}」，违反说话规范`);
  }
  for (const t of ['layoff', 'laid off', 'restructure', 'optimization', 'optimize']) {
    if (new RegExp(`\\b${t}\\b`, 'i').test(enPay)) bad(K, `英文载荷里出现 ${t}（英文描述也会喂给画面，别把中文层的合规问题从英文绕回来）`);
  }

  // 闸6 正向提示词只写正向：描述段与声音段（不含 <d>）扫否定字/否定词
  const scanPos = (lang, txt) => {
    const clean = txt.replace(/<d>[\s\S]*?<\/d>/g, '（台词）');
    for (const l of clean.split('\n').filter(x => x.trim())) {
      const hit = (l.match(lang === 'cn' ? cnNeg : enNeg) || []).filter(w => !WHITELIST.some(x => l.includes(x)));
      if (hit.length) bad(K, `${lang === 'cn' ? '中文' : '英文'}描述段出现否定写法「${hit.join('、')}」→ 挪进负向提示词：${l.slice(0, 46)}…`);
    }
  };
  scanPos('cn', cnPay); scanPos('en', enPay);

  // 闸7 锚点存活度：每条锚点在英文载荷里的出现次数 >= 表里 min（写了两次才稳）；段锚点必须覆盖成员镜的锚点
  const anchorBy = Object.fromEntries(G['外观锚点'].map(a => [a.id, a]));
  for (const sm of members) for (const id of sm.anchors || []) if (!(seg.anchors || []).includes(id)) bad(K, `成员镜 ${sm.key} 的锚点「${id}」在段的 anchors 里漏了`);
  for (const id of seg.anchors || []) {
    const a = anchorBy[id]; if (!a) { bad(K, `anchors 里的「${id}」在 glossary 外观锚点表里没有`); continue; }
    let n = 0;
    for (const form of a.en) n += (enPay.match(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')) || []).length;
    if (n < a.min) bad(K, `锚点「${id}」英文一共只出现 ${n} 次（认可写法：${a.en.join(' / ')}），要求 ≥${a.min}（锚点稳健度≈写了几次）`);
    if (!cnPay.includes(a.cn)) soft(K, `锚点「${id}」的中文词「${a.cn}」在中文载荷里找不到，中英用词可能已换`);
    a.__count = n;
  }
  const anchorCounts = Object.fromEntries((seg.anchors || []).map(id => [id, anchorBy[id] ? anchorBy[id].__count : null]));

  // 闸8 术语覆盖：中文出现词条时，英文必须有对应译法（这就是"改了中文没同步英文"的探测器）
  const termGroups = [...G['外观锚点'].map(a => ({ cn: a.cn, ens: a.en })), ...G['导演与影像'].map(a => ({ cn: a.cn, ens: a.en })),
    ...G['人物'].map(a => ({ cn: a.cn, ens: a.en })), ...G['状态（同机位三状态）'].map(a => ({ cn: a.cn, ens: a.en }))];
  for (const t of termGroups) {
    if (!cnPay.includes(t.cn)) continue;
    if (!t.ens.some(e => new RegExp(e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(enPay)))
      bad(K, `中文有「${t.cn}」但英文里没有 glossary 认可的译法（[${t.ens.join(' / ')}]）→ 中文被改过而英文待同步`);
  }
  for (const t of G['禁词条目']['禁用译法'] || []) if (new RegExp(`\\b${t}\\b`, 'i').test(enPay)) bad(K, `英文用了禁用译法 ${t}`);

  // 闸9 时长/帧数：官方只接受 4–15 的整数秒；帧数落 17k+5 网格；反算必须回到同一个值
  if (!Number.isInteger(seg.dur)) bad(K, `dur=${seg.dur} 不是整数秒（官方：H3 输出时长 4～15 秒，仅支持整数值）`);
  if (seg.dur < 4 || seg.dur > 15) bad(K, `dur=${seg.dur} 出官方区间 4–15 秒`);
  const f = framesOf(seg.dur);
  if (!f) bad(K, `dur=${seg.dur} 对齐后超过 512 帧上限`);
  if (f % 17 !== 5) bad(K, `帧数 ${f} 不在 17k+5 网格上`);
  const back = Math.round(f / FPS);
  if (framesOf(back) !== f) bad(K, `dur=${seg.dur} → ${f} 帧，但按 ${back}s 复算会跳到 ${framesOf(back)} 帧，导演台 UI 会把你的值改吸附`);
  if (seg.frames && seg.frames !== f) bad(K, `JSON 里 frames=${seg.frames} 与 dur 算出的 ${f} 不符`);

  // 闸10 切点与台词（结构化：拿声明的 cut_at/span/at/ends 对账，不再从英文文本里猜）
  const realDur = f / FPS;
  let acc = 0;
  blocks.forEach((b, i) => {
    const sm = members[i]; const at = t2s(b.at);
    if (!sm) return;
    if (b.at !== sm.cut_at) bad(K, `${sm.key} 声明 cut_at=${sm.cut_at}，描述段里 [Shot ${b.n}] 写的是 ${b.at}`);
    if (Math.abs(at - acc) > 0.001) bad(K, `第 ${i + 1} 镜的切点 ${b.at} 与上一镜末尾 ${s2t(acc)} 差 ${(at - acc).toFixed(3)}s（占时加重要等于切点）`);
    acc = at + sm.span;
  });
  if (Math.abs(acc - seg.dur) > 0.001) bad(K, `各镜占时之和 ${acc.toFixed(2)}s ≠ 段 dur ${seg.dur}s（末镜应吃掉到段尾，网格余量另算 span_real）`);
  for (const d of seg.dialogue || []) {
    const b = blocks[d.shot - 1];
    if (!b) { bad(K, `对白 ${d.id} 挂在第 ${d.shot} 镜，段里没有这一镜`); continue; }
    const nxt = blocks[d.shot] ? t2s(blocks[d.shot].at) : realDur;
    const at = t2s(d.at), ends = t2s(d.ends || d.at);
    if (at == null || ends == null) { bad(K, `对白 ${d.id} 缺 at/ends 时间码`); continue; }
    if (ends <= at) bad(K, `对白 ${d.id} ends(${ends}) 不比 at(${at}) 晚`);
    if (at < t2s(b.at) || ends > nxt) bad(K, `对白 ${d.id}（${at}→${ends}s）没落在 [Shot ${b.n}]（${t2s(b.at)}→${nxt}s）里 —— 台词必须在本镜内说完`);
    const bleed = nxt - ends;
    if (bleed < 1.3 - 0.005) bad(K, `对白 ${d.id} 尾音 ${ends}s 距下一切点 ${nxt}s 只有 ${bleed.toFixed(2)}s，实测切点漂向早（段2 早 1.08s、段4 早 1.29s），要求 ≥1.3s 出血`);
    const prevBleed = at - t2s(b.at);
    if (prevBleed < 0.3) soft(K, `对白 ${d.id} 起句压在 [Shot ${b.n}] 开头 ${prevBleed.toFixed(2)}s 处，切点若漂晚会把首字吃掉`);
  }

  // 闸11 同机位状态块：同组成员镜的前 3 行（机位/光源/镜片）必须逐字一致，锚点与参考图也要一致
  for (const sm of members) {
    if (!sm.state_group) continue;
    const b = blocks[sm.shot_in_seg - 1]; if (!b) continue;
    const frozen = b.cn.slice(0, STATE_FROZEN_LINES).map(l => fold(stripShot(l))).join('|') + '@@' +
      b.en.slice(0, STATE_FROZEN_LINES).map(l => fold(stripShot(l))).join('|');
    const sig = JSON.stringify([frozen, [...(sm.anchors || [])].sort(), (seg.refs || []).map(r => r.file).sort()]);
    const g = (nextSync.__groups ||= {});
    if (g[sm.state_group] && g[sm.state_group].sig !== sig) {
      const other = g[sm.state_group];
      bad(K, `同组「${sm.state_group}」的状态块不一致：${other.key} 与 ${K} 的机位/光源/镜片行、锚点或参考图有差异（改一段要全组一起改）`);
    }
    g[sm.state_group] ||= { sig, key: `${K}·Shot ${sm.shot_in_seg}` };
  }

  // 闸12 引用文件存在 + 词数尺子（按镜数放大）
  for (const r of seg.refs || []) if (!fs.existsSync(path.join(ROOT, r.file))) bad(K, `参考图不存在：${r.file}`);
  const negs = seg.neg || [];
  for (const nk of negs) if (!G['负向提示词'][nk]) bad(K, `负向提示词键「${nk}」在 glossary 里没有`);
  const words = (enPay.match(/[A-Za-z][A-Za-z'’-]*/g) || []).length;
  const ddLines = seg.sections.detailed_description.en.length;
  const ddWords = (seg.sections.detailed_description.en.join(' ').match(/[A-Za-z][A-Za-z'’-]*/g) || []).length;
  const n = Math.max(1, members.length);
  if (ddWords < 120 * n || ddWords > 340 * n) soft(K, `detailed_description 英文 ${ddWords} 词（${n} 镜，尺子 120–340 词/镜）；skill 的 350–500 词是按整片给的，我们按镜数折`);
  if (ddLines < 5 * n || ddLines > 12 * n) soft(K, `描述段 ${ddLines} 行（${n} 镜，尺子 5–12 行/镜含段级风格行）`);

  // 闸13 同步指纹：中文行了、英文没动 = 待同步，直接拦
  const snap = {};
  for (const s of SECTIONS) snap[s] = { cn: h(seg.sections[s].cn.join('\n')), en: h(seg.sections[s].en.join('\n')) };
  nextSync[K] = { dur: seg.dur, shots: seg.shots, anchors: seg.anchors, sections: snap };
  if (!STALE_ONLY) {
    for (const s of SECTIONS) {
      const p = prev[K]; if (!p || !p.sections || !p.sections[s]) continue;
      const cnChanged = p.sections[s].cn !== snap[s].cn;
      const enChanged = p.sections[s].en !== snap[s].en;
      if (cnChanged && enChanged) continue;              // 一起改了 = 人已经在同步
      if (cnChanged && !enChanged) {
        bad(K, `${s}：中文改了但英文没跟上 → 英文是提交给导演台的载荷，必须同步重写`);
        snap[s] = p.sections[s];   // 把指纹冻回改动前：英文不重写就每次都拦，不会"跑第二遍就绿了"
      }
      if (!cnChanged && enChanged) soft(K, `${s}：只改了英文。中文才是源，请把这行改动回填到中文`);
    }
  }

  // 闸14 音频参考契约：<Audio N> 一旦被引用，必须"有定义 + 有音频关系词 + 段里挂了文件 + summary 点明 audio"
  //   （skill ref-en.txt §2.4/§3/§4.2/§5.4：音频关系词只有 fully_copy | partially_copy | reference | weak_reference）
  const audiosUsed = [...new Set((cnPay.match(/<Audio \d+>/g) || []))];
  const raRaw = seg.ref_audios || [];
  const ra = [];
  for (const r of raRaw) {
    if (!V.voices[r.asset]) { bad(K, `${r.label} 的 asset=${r.asset} 在 voices.json 里没有这条音色：音色挂在角色上，段里只登记资产键`); continue; }
    if (!(V.voices[r.asset].speaker_tags || []).includes(r.sp))
      bad(K, `${r.label} 说自己是 ${r.sp}，但 ${r.asset} 在 voices.json 里登记的话者是 ${(V.voices[r.asset].speaker_tags || []).join('/') || '（空）'}`);
    if (!V.voices[r.asset].render)
      bad(K, `${r.asset} 的音色还没排产（render=false），段里却挂了 ${r.label}：先 node shots/build_voice_ref.mjs 把它渲出来`);
    ra.push(resolveAudio(V, r, ROOT));
  }
  const aNums = audiosUsed.map(x => Number(/\d+/.exec(x)[0])).sort((a, b) => a - b);
  if (aNums.length && (aNums[0] !== 1 || aNums.some((v, i) => v !== i + 1))) bad(K, `<Audio> 编号不是从 1 连续：${aNums.join(',')}`);
  for (const a of audiosUsed) {
    if (!seg.sections.subject_definitions.cn.some(l => l.startsWith(`${a} 是`) || l.startsWith(`${a}是`)))
      bad(K, `${a} 在 subject_definitions 里没有以「${a} 是…」开头的定义行`);
    const ret = seg.sections.retention_analysis.cn.find(l => l.startsWith(`${a}:`));
    if (!ret) bad(K, `${a} 缺 retention_analysis 行，应写成 ${a}: reference - …（音频四类关系词）`);
    else if (!/^(fully_copy|partially_copy|reference|weak_reference)\b/.test(ret.slice(a.length + 2)))
      bad(K, `${a} 的关系词不在音频四类里（fully_copy/partially_copy/reference/weak_reference）：${ret.slice(a.length + 2, a.length + 30)}`);
    if (!seg.sections.detailed_description.cn.some(l => l.includes(a)))
      bad(K, `${a} 没在描述段里落到出声的那一句上（skill：在音频关系生效的镜里引用它）`);
    const e = ra.find(r => r.label === a);
    if (!e) bad(K, `${a} 被正文引用，但段的 ref_audios 里没有它（导演台该段得挂上这条音频）`);
    else if (!e.ready) soft(K, `${a}（${e.asset} ${e.name_cn}）的本地文件还没生成：${e.local}（跑 shots/build_voice_ref.mjs 出的那条语音链，再转 32kHz 立体声 wav 传到 KS input/${e.remote}）`);
    else if (!e.qc) soft(K, `${a}（${e.asset}）文件在了但 voices.json 里没有 files.qc：量平与 ASR 对齐闸没登记过，别当已验收（node shots/pull_voice.mjs --measure && node shots/record_voice_qc.mjs <锚点prompt_id>）`);
    else {
      const q = e.qc;
      if (q.sr !== 32000 || q.ch !== 2) bad(K, `${a}（${e.asset}）锚点规格不是 32kHz 立体声（实测 ${q.sr}Hz/${q.ch}ch）：导演台的参考音频要吃这个规格`);
      if (!(q.peak_dbfs <= -0.5)) bad(K, `${a}（${e.asset}）peak ${q.peak_dbfs}dBFS 高于 -0.5：有削顶风险，回去把 Studio 的 peak_limit_dbfs 压到 -1 重跑`);
      if (!(q.seconds >= 5.17 && q.seconds <= 15.08)) bad(K, `${a}（${e.asset}）时长 ${q.seconds}s 不在语音渲染的允许区间 5.17–15.08s 内`);
      if (!q.pass_ratio || !(q.asr_ratio >= 0.8)) bad(K, `${a}（${e.asset}）ASR 对齐 ${q.asr_ratio}（阈值 0.80）不过：锚点里咬出来的字与脚本对不上，这副嗓子不能用作参照（听到的是「${q.asr_got || '?'}」，要的是「${q.asr_expect || '?'}」）`);
    }
  }
  for (const r of ra) {
    if (!audiosUsed.includes(r.label)) bad(K, `ref_audios 挂了 ${r.label} 但正文没引用它（${r.local}）`);
    if (!r.remote) bad(K, `${r.label} 缺 KS 上的路径，导演台挂不上（voices.json 的 files.ks_wav）`);
  }
  const sumCn = (seg.sections.summary.cn[0] || '');
  if (audiosUsed.length && !/audio (reference|reuse)/.test(seg.sections.summary.en[0] || ''))
    bad(K, `段里用了 <Audio>，summary 前缀必须含 audio reference / audio reuse（skill：任务类型用 + 连起来）`);
  if (!audiosUsed.length && /audio (reference|reuse)/.test(seg.sections.summary.en[0] || ''))
    bad(K, `summary 写了 audio 关系，段里却没有任何 <Audio>`);
  // 闸15 角色↔音色绑定对账：voices.json 是唯一依据，三处必须逐字对上
  //   ① subject_definitions 的定义行含 voice_cn（中文）与 voice_en（英文）原文；
  //   ② dialogue[].who 用 · 切出的最后一段就是 voice_cn（台词表里的音色形容不许另写一套）；
  //   ③ 锚点音频里说的句子不能等于本段任何一句真实台词（skill：只参照音色时不得搬原对白）。
  for (const e of ra) {
    const v = V.voices[e.asset];
    const defCn = seg.sections.subject_definitions.cn.find(l => l.startsWith(`${e.label} 是`) || l.startsWith(`${e.label}是`));
    const defEn = seg.sections.subject_definitions.en.find(l => l.startsWith(`${e.label} is`));
    if (defCn && !defCn.includes(v.voice_cn))
      bad(K, `${e.label} 的定义行与 voices.json 的 voice_cn 不逐字一致（要改嗓子改那张表，别在提示词里另写一句）：${v.voice_cn}`);
    if (!defEn) bad(K, `${e.label} 的英文定义行找不到（应以 ${e.label} is the voice-timbre reference anchor for … 开头）`);
    else if (!defEn.includes(v.voice_en))
      bad(K, `${e.label} 的英文定义行没含 voices.json 的 voice_en 原文（同一份英文还要进锚点工作流的 voice_description，两处只许一个来源）`);
  }
  for (const d of seg.dialogue || []) {
    if (!d.voice_ref) { if (audiosUsed.length) soft(K, `对白 ${d.id} 没挂 voice_ref：这一句跟着哪条音色走要写明`); continue; }
    const e = ra.find(r => r.label === d.voice_ref);
    if (!e) { bad(K, `对白 ${d.id} 的 voice_ref=${d.voice_ref} 在 ref_audios 里没有`); continue; }
    if (e.sp !== d.id) bad(K, `${d.voice_ref} 绑的说话人是 ${e.sp}，与对白 ${d.id} 不符`);
    const tail = String(d.who || '').split('·').map(x => x.trim()).filter(Boolean).pop() || '';
    if (tail !== e.voice_cn)
      bad(K, `对白 ${d.id} 的 who 末段与 voices.json 的 voice_cn 不一致（"${tail}" ≠ "${e.voice_cn}"）：音色形容只有一份`);
    if (V.voices[e.asset].anchor.line_cn === d.cn)
      bad(K, `对白 ${d.id} 与 ${e.label} 的锚点句撞了（都是「${d.cn}」）：锚点要换成同角色、同语气的另一句，否则等于把参考音频的词搬进目标视频`);
    if (!seg.sections.detailed_description.cn.some(l => l.includes(`${d.voice_ref}`)) && audiosUsed.includes(d.voice_ref))
      soft(K, `对白 ${d.id} 声明跟 ${d.voice_ref} 走，但描述段里没有把它两个写在同一行`);
  }

  // 闸16a 台词面语速：每句的开口单位数 ÷ 它自己占的时长（at→ends）必须落进尺子里，
  //   否则这一句在画面上要么说不完（挤、糊、被截），要么拖。单句超 15 字按漫剧规范直接拦。
  for (const d of seg.dialogue || []) {
    const a = t2s(d.at), z = t2s(d.ends);
    if (a === null || z === null) { bad(K, `对白 ${d.id} 的 at/ends 不是 00:SS.mmm 形态（${d.at} / ${d.ends}），语速没法算`); continue; }
    const span = z - a;
    if (span <= 0) { bad(K, `对白 ${d.id} 的 ends(${d.ends}) 没在 at(${d.at}) 之后，窗口是负/零`); continue; }
    if (z > seg.dur + 0.001) bad(K, `对白 ${d.id} 说到 ${z.toFixed(2)}s，超出本段 ${seg.dur}s：段尾会把这句切断`);
    const R = lineRate(d.cn, span, RATE);
    if (R.cps === null) { bad(K, `对白 ${d.id} 数不出开口单位（「${d.cn}」里没有汉字/数字/拉丁词）：这句没法核语速，也不能提交`); continue; }
    if (R.units <= 2 && INTERJ.test(d.cn.trim())) { soft(K, `对白 ${d.id}「${d.cn}」=简短语气词：10-25 裁决豁免语速闸（任何窗口都装不下 4 字/秒），已标记，节奏后期裁剪`); continue; }
    if (R.units > RATE.line_max) bad(K, `对白 ${d.id} ${R.units} 个开口单位，超漫剧单句上限 ${RATE.line_max}：「${d.cn}」——拆成两句（第二段挂下一个时间码）或把可省的字删掉`);
    if (R.cps > RATE.max) bad(K, `对白 ${d.id} 语速 ${R.cps.toFixed(2)} 字/秒（${R.units} 单位 ÷ ${span.toFixed(2)}s）高于 ${RATE.max}：这窗口说不完，只能糊；把 ends 放到 ${R.secAtHi.toFixed(2)}s 以后或删字`);
    else if (R.cps < RATE.min) bad(K, `对白 ${d.id} 语速 ${R.cps.toFixed(2)} 字/秒低于 ${RATE.min}：拖；窗口收到 ${R.secAtLo.toFixed(2)}s 或把这句并进上一句`);
    else if (R.grade === 'soft') soft(K, `对白 ${d.id} 语速 ${R.cps.toFixed(2)} 字/秒（绿区 ${RATE.lo}–${RATE.hi}）：${R.cps < RATE.lo ? `偏拖，收到 ${R.secAtLo.toFixed(2)}s 就进绿区（这句留神是刻意慢，深夜场可以就这样）` : '偏挤，念一遍看吃不吃字'}｜「${d.cn}」`);
  }

  report.push({
    key: K, no: seg.no, kind: 'segment', cn_title: seg.cn_title, scene: seg.scene, shots: seg.shots,
    dur: seg.dur, frames: f, realDur, words, ddWords, ddLines,
    mode: 'ref2va', cut_at: blocks.map(b => b.at), neg: negs,
    anchorCounts, risk: seg.risk || [], human: seg.human || [], rhythm: seg.rhythm || '',
    director: seg.director || '', refs: seg.refs || [], ref_audios: ra, audio_labels: audiosUsed,
    dialogue: seg.dialogue || [],
    enPay, cnPay,
  });
}

// 闸15 的第三处对账：排产清单 vs 锚点工作流文件（voices.json 改了却忘了重出工作流，这里红）
{
  const WFV = WF_ALT || path.join(ROOT, 'H3音色锚点_EP1.json');
  const need = renderList(V).filter(v => J.segments.some(s => (s.ref_audios || []).some(r => r.asset === v.id)));
  if (!fs.existsSync(WFV)) {
    if (need.length) bad('voices', `锚点工作流不在（${path.basename(WFV)}）：node shots/build_voice_ref.mjs`);
  } else {
    const w = JSON.parse(fs.readFileSync(WFV, 'utf8'));
    const prof = w.nodes.filter(n => n.type === 'MiniMaxH3VoiceProfileT8');
    const plan = w.nodes.filter(n => n.type === 'MiniMaxH3SpeechPlanT8');
    // 同一节点里 widget 值存了两份：widgets_values（按顺序的数组）与 widgets_values_named（带键名）。
    // 导演台与 litegraph 各读一份，所以两份都得对得上 voices.json——只查 named 会让数组那份偷偷过期。
    const widgetOf = (n, key, where) => {
      const named = (n.widgets_values_named || {})[key];
      const i = Object.keys(n.widgets_values_named || {}).indexOf(key);
      const pos = i >= 0 ? (n.widgets_values || [])[i] : undefined;
      if (i < 0) bad('voices', `${where} 里没有键名 ${key}：读不到就闸不住，重出工作流`);
      else if (pos !== named) bad('voices', `${where} 的 ${key} 两份不一致（widgets_values 与 widgets_values_named 对不上），闸无从判定哪份是真的：重出工作流`);
      return named;
    };
    for (const v of need) {
      const p = prof.find(n => (n.widgets_values_named || {}).speaker_id === (v.files.speaker_id || v.files.library));
      if (!p) { bad('voices', `${v.id} 在锚点工作流里没有对应的音色档案节点：node shots/build_voice_ref.mjs 重出`); continue; }
      const pl = plan.find(n => String((n.properties || {}).cn_title || '').endsWith(v.id));
      if (!pl) { bad('voices', `锚点工作流里找不到「台词计划 ${v.id}」节点：重出工作流`); continue; }
      if (widgetOf(p, 'voice_description', `${v.id} 音色档案`) !== v.voice_en)
        bad('voices', `${v.id} 工作流里的 voice_description 与 voices.json 的 voice_en 不是同一句：重出工作流，别在两边各改各的`);
      if (widgetOf(pl, 'text', `${v.id} 台词计划`) !== v.anchor.line_cn)
        bad('voices', `${v.id} 工作流里的锚点句与 voices.json 的 anchor.line_cn 不一致：重出工作流`);
      if (widgetOf(pl, 'acting_direction', `${v.id} 台词计划`) !== v.anchor.acting_en)
        bad('voices', `${v.id} 工作流里的表演指示与 voices.json 的 anchor.acting_en 不一致：重出工作流`);
    }
    // render_seconds 也归这一类：它现在是语速尺子的分母，Studio 里那份若与表里不一致，闸16 的数字就是假的。
    //   逐节点比，靠连线找 plan（不能按"渲染窗值的集合"比：一条嗓子排两遍时长就会多出一整条，计数闸会瞎）。
    const links = (w.links || []).filter(Boolean);
    const all = renderList(V).map(x => ({ id: x.id, ...x }));
    for (const sn of w.nodes.filter(n => n.type === 'MiniMaxH3SpeechStudioT8')) {
      const key = String((sn.properties || {}).cn_title || '');
      const m = /(A\d{2}|D\d{2})\s*$/.exec(key);
      const v = all.find(x => m && x.id === m[1]);
      if (!v) { bad('voices', `渲染节点 #${sn.id}「${key.trim()}」对不上任何排产角色（cn_title 末尾要有 A0x/D0x，且该角色 render=true）：重出工作流`); continue; }
      const slot = (sn.inputs || []).findIndex(x => x.name === 'speech_plan');
      // litegraph 的连线元组是 [线号, 源节点, 源槽, 目标节点, 目标槽, 类型]
      const lnk = links.find(l => String(l[3]) === String(sn.id) && l[4] === slot);
      const src = lnk && w.nodes.find(n => String(n.id) === String(lnk[1]));
      if (!src) { bad('voices', `渲染节点 #${sn.id}（${v.id}）找不到 speech_plan 的上游：闸16 无从核 render_seconds`); continue; }
      if (widgetOf(src, 'text', `${v.id} 台词计划`) !== v.anchor.line_cn)
        bad('voices', `渲染节点 #${sn.id}（${v.id}）上游 plan 的锚点句与 voices.json 不一致：重出工作流`);
      if (widgetOf(sn, 'render_seconds', `${v.id} 渲染窗`) !== v.anchor.render_seconds)
        bad('voices', `${v.id} 的渲染窗在工作流里是 ${widgetOf(sn, 'render_seconds', `${v.id} 渲染窗`)}s，voices.json 要 ${v.anchor.render_seconds}s：重出工作流，语速尺子的分母两边必须同一个数`);
    }
  }
}

// 闸16b 锚点面语速：锚点句的开口单位数必须配得上 render_seconds。
//   装得下（按上限语速 + 每个句读留 0.25s 气口）是硬闸——装不下就会被截或挤成糊的；
//   不空窗（窗里大半是静音=参考内容不足）是提醒；跑完之后再用实测的有声时长反算真实语速核一遍。
{
  for (const [id, x] of Object.entries(V.voices)) {
    const q = (x.files || {}).qc;
    const R = anchorRate(V, id, q && q.asr_span);
    if (!R.units) { if (x.render) bad('voices', `${id} 排了产却没有 anchor.line_cn：锚点句是音色档案的一部分`); continue; }
    if (R.render_seconds === null) { bad('voices', `${id} 缺 render_seconds（SpeechStudioT8 的取值域 5.17–15.08）`); continue; }
    const { line, units: u, pause, rs, need, cap, density } = R;
    if (!R.fits) bad('voices', `${id} 锚点「${line}」${u} 个开口单位按 ${RATE.anchor_cps} 字/秒 + ${pause} 个气口要 ${need.toFixed(2)}s，窗口只有 ${rs}s：会把话说截。加窗到 ${Math.ceil(need * 100) / 100}s，或减到 ${cap} 个单位以内`);
    if (R.empty) soft('voices', `${id} 锚点窗内密度 ${density.toFixed(2)} 字/秒，低于 ${RATE.anchor_floor}：窗里一多半是静音，参考内容偏薄，缩窗到 ${(u / RATE.anchor_floor).toFixed(2)}s 或补字`);
    if (R.measured && R.measured.cps !== null) {
      // 实测尺子：用 Whisper 词时间戳的首末跨度（record_voice_qc 会拿本地能量跨度对过账才登记）。
      //   不用 voiced_ratio 当分母——它把词内轻音也剔掉，实测会把语速高估 1.5–1.6 倍。
      const eff = R.measured.cps;
      if (eff > RATE.max) bad('voices', `${id} 实测语速 ${eff.toFixed(2)} 字/秒（${u} 单位 ÷ 跨度 ${q.asr_span}s）高于 ${RATE.max}：这副嗓子说得过快，锚点不能当参照`);
      else if (eff < RATE.min) bad('voices', `${id} 实测语速 ${eff.toFixed(2)} 字/秒低于 ${RATE.min}：拖`);
      else if (R.measured.grade === 'soft') soft('voices', `${id} 实测语速 ${eff.toFixed(2)} 字/秒（绿区 ${RATE.lo}–${RATE.hi}；窗 ${q.seconds}s，说满 ${q.asr_span}s，尾留 ${Math.max(0, q.seconds - q.asr_span).toFixed(2)}s）`);
    } else if (q) {
      soft('voices', `${id} 有实测但没有跨度探针（asr_span 为空=两探针没对上）：语速这一维只按窗口核过，重跑 bash 那一条 run_asr_anchor.sh`);
    }
  }
}

// 闸17 嗓子身份对账（SIM）：这一版产物是不是"上一版同角色产物"的那副嗓子。
//   数由 ~/.qoder-cn/skills/drama-episode-pipeline/scripts/run_sim.mjs --voices=shots/voices.json 在 KS 上用与插件 _speaker_cosine 同一条算法量出来，写进 voices.json 的 files.qc.sim；
//   阈值只在 _SIM.bands 一处。标定结论（_SIM.结论）：这把尺子能拦"根本不是这个角色/换了性别"（那种对在 0.58 以下），
//   但拦不住也证不了"两个男声观众分不分得开"——所以只当粗闸用，分开度归耳朵。
{
  const SIM = simBands(V);
  for (const [id, x] of Object.entries(V.voices)) {
    if (!x.render) continue;
    const f = x.files || {};
    const q = f.qc;
    if (!q) continue;   // 闸14 已经拦了"排了产却没实测"，这里不重复报
    const s = q.sim;
    if (!s) { bad('voices', `${id} 有实测却没有 files.qc.sim：这一版产物是不是这副嗓子没人核过。跑 node ~/.qoder-cn/skills/drama-episode-pipeline/scripts/run_sim.mjs --voices=shots/voices.json`); continue; }
    if (!(typeof s.self_min === 'number' && s.self_min >= SIM.self_zero))
      bad('voices', `${id} 的 SIM 零点 self_min=${s.self_min}（要求 ≥${SIM.self_zero}）：探针那条管线坏了，这份数不作数，修完重跑`);
    const made = f.generated_at || q.at;   // 这版产物是哪一刻落盘的（generated_at 在 files 面上，老记录只有 qc.at）
    if (made && s.at && s.at < made)
      bad('voices', `${id} 的 SIM 量于 ${s.at}，音频生成于 ${made}：产物换过版，SIM 是旧的那版，重跑 node ~/.qoder-cn/skills/drama-episode-pipeline/scripts/run_sim.mjs --voices=shots/voices.json`);
    if (s.vs_prev === null || s.vs_prev === undefined) {
      soft('voices', `${id} 没有 prev_ks_wav（首版产物）：闸17 这次只能核别的嗓子离得远不远，"回来的还是不是这副嗓子"这一维没有可比对象`);
    } else if (!(typeof s.vs_prev === 'number')) {
      bad('voices', `${id} 的 vs_prev 不是数（${s.vs_prev}）：run_sim 输出被手改过，重跑`);
    } else if (s.vs_prev < SIM.vs_prev_floor) {
      bad('voices', `${id} 与上一版产物（同角色、不同句）的余弦 ${s.vs_prev.toFixed(4)} 低于 ${SIM.vs_prev_floor}：回来的嗓子已经不是这个人，这版锚点不能当音色锚`);
    }
    // 本体↔替身：机器只核"还是同一副嗓子"（染色不该把人换掉）；"观众分不分得开"这把尺子量不了，明说归耳朵。
    if (x.derived_from && s.cross) {
      const sep = s.cross[x.derived_from];
      if (typeof sep !== 'number') soft('voices', `${id} 的 cross 里没有本体 ${x.derived_from}：重跑 node ~/.qoder-cn/skills/drama-episode-pipeline/scripts/run_sim.mjs --voices=shots/voices.json 补上`);
      else if (sep < SIM.vs_prev_floor) bad('voices', `${id}（替身）与本体 ${x.derived_from} 的余弦 ${sep.toFixed(4)} 低于 ${SIM.vs_prev_floor}：轻电子染色把这副嗓子换成另一个人了，回到 voices.json 把 ${id} 的 voice_cn/anchor 的染色词降一档`);
      else soft('voices', `${id}（替身）与本体 ${x.derived_from} 的余弦 ${sep.toFixed(4)}：这只会告诉你"还是同一副嗓子"。要不要听得出是两个人，机器量不了（标定：同身份跨产物本身就 0.89–0.97，男男之间 0.87–0.95 重叠），请在资产页逐条听 ${x.derived_from} 与 ${id}。报告线 ${SIM.separation_report_only}`);
    }
  }
}

// —— 镜级与图层镜的闸 ——
for (const shot of J.shots) {
  const K = shot.key;
  for (const L of shot.layers || []) {
    if (/待建/.test(L.file)) soft(K, `图层未建：${L.file}`);
    else if (!fs.existsSync(path.join(ROOT, L.file))) bad(K, `图层文件不存在：${L.file}`);
  }
  if (shot.kind === 'post') {
    if (!shot.layers || !shot.layers.length) bad(K, '标注为 post 却没有图层规格');
    const dur1 = Math.round(shot.dur * 10) / 10;
    if (dur1 !== shot.dur) bad(K, `dur=${shot.dur} 一位小数都不满足（图层镜也一样，剪辑尺子按 0.1s 走）`);
    if (shot.seg) bad(K, '图层镜不该挂 seg（它不进模型）');
    report.push({ key: K, no: shot.no, kind: 'post', dur: shot.dur, frames: null, cn_title: shot.cn_title, words: 0, sections: null, layers: shot.layers, director: shot.director, risk: shot.risk || [], human: shot.human || [] });
    continue;
  }
  if (!shot.seg) bad(K, 'kind=h3 却没有所属段（seg）');
  const d1 = Math.round(shot.span * 10) / 10;
  if (d1 !== shot.span) bad(K, `span=${shot.span} 不是一位小数`);
  if (t2s(shot.cut_at) == null) bad(K, `cut_at=${shot.cut_at} 形态不是 MM:SS.mmm`);
}

// 全局：镜号非递减且 1–10 全覆盖（同机位多状态会共用一个镜号，这是设计不是错）
const nos = J.shots.map(s => s.no);
for (let i = 1; i < nos.length; i++) if (nos[i] < nos[i - 1]) bad('全局', `镜号倒序：第 ${i + 1} 项 ${nos[i]} 出现在 ${nos[i - 1]} 之后`);
const want = 10, have = new Set(nos);
for (let n = 1; n <= want; n++) if (!have.has(n)) bad('全局', `镜 ${n} 在镜头层里缺席`);
if (have.size !== want) bad('全局', `镜号种类数 ${have.size}，应为 ${want}`);
// 全局：每个 h3 镜恰好被一段用一次
const usedBy = {};
for (const seg of J.segments) for (const k of seg.shots) (usedBy[k] ||= []).push(seg.key);
for (const s of J.shots.filter(x => x.kind === 'h3')) {
  const u = usedBy[s.key] || [];
  if (u.length !== 1) bad('全局', `${s.key} 被 ${u.length} 个段引用（应为 1）：${u.join(',')}`);
}
for (const r of report.filter(x => x.kind === 'segment')) {
  if (!/lit only by the practical sources visible inside the frame/.test(r.enPay))
    bad(r.key, '描述段里没写"只用画面里真实存在的光源"——设定影像基准第 1 条，每段都要有');
  if (!/\bcinematic\b/i.test(r.enPay) || !/\blive-action\b/i.test(r.enPay))
    bad(r.key, '真人写实定位要求每段开头都是 Live-action, cinematic');
}

fs.mkdirSync(OUT, { recursive: true });
if (!STALE_ONLY) {
  for (const r of report.filter(x => x.kind === 'segment')) {
    fs.writeFileSync(path.join(OUT, `${r.key}.en.txt`), r.enPay);
    fs.writeFileSync(path.join(OUT, `${r.key}.cn.txt`), r.cnPay);
    const seg = J.segments.find(s => s.key === r.key);
    const neg = (seg.neg || []).map(k => G['负向提示词'][k]).filter(Boolean).join(', ');
    fs.writeFileSync(path.join(OUT, `${r.key}.submit.json`), JSON.stringify({
      segment: r.key, contains: r.shots, title: r.cn_title,
      durationSec: r.dur, frameCount: r.frames, fps: FPS, realDurationSec: Number(r.realDur.toFixed(3)),
      prompt_file: `shots/payload/${r.key}.en.txt`, prompt_words: r.words,
      refs: (seg.refs || []).map(x => ({ label: x.label, file: x.file })),
      ref_audios: (r.ref_audios || []).map(x => ({ label: x.label, speaker: x.sp, asset: x.asset, who: x.name_cn, timbre: x.voice_cn, file: x.local, on_ks: x.remote, ready: x.ready })),
      negative_prompt: neg,
      note: '把 prompt_file 全文粘进导演台该段的文本框；durationSec 填整数、帧数会自动吸附到 frameCount；shift_video 6 / shift_audio 3（8 步 Turbo @768p 那一档）。' +
        ((r.ref_audios || []).length ? `本段还要在"参考音频"里挂 ${r.ref_audios.length} 条：<Audio 1> 起按编号顺序对应 on_ks 里的路径，音色由 shots/voices.json 绑定到角色（先把 wav 传进 KS 的 input/）。` : ''),
    }, null, 2) + '\n');
  }
  const keep = (() => { const o = {}; for (const k in nextSync) if (k !== '__groups') o[k] = nextSync[k]; return o; })();
  fs.writeFileSync(SYNC, JSON.stringify(keep, null, 1));
  fs.writeFileSync(path.join(path.dirname(EP1_PATH), 'report.json'), JSON.stringify({ at: new Date().toISOString(), fail, warn, report }, null, 1));
}

const segs = report.filter(r => r.kind === 'segment');
const totalFrames = segs.reduce((a, r) => a + r.frames, 0);
const totalDur = segs.reduce((a, r) => a + r.dur, 0);
const totalReal = segs.reduce((a, r) => a + r.realDur, 0);
const postN = report.filter(r => r.kind === 'post').length;
console.log(`段 ${segs.length}（提交单位）· 镜 ${J.shots.length}（进模型 ${J.shots.filter(s => s.kind === 'h3').length} / 图层 ${postN}）`);
console.log(`提交时长 ${totalDur}s → 网格实长 ${totalReal.toFixed(2)}s = ${totalFrames} 帧 @${FPS}fps`);
for (const r of segs) console.log(`  ${r.key} ${r.cn_title}｜${r.shots.map(k => (shotBy[k] || {}).no).join('+')}镜 ` +
  `${r.dur}s/${r.frames}帧（实 ${r.realDur.toFixed(3)}s）切点 ${r.cut_at.slice(1).join(' ') || '—'}｜英文 ${r.words} 词，描述段 ${r.ddWords} 词/${r.ddLines} 行`);
if (warn.length) console.log(`\n— 提醒 ${warn.length} 条 —\n` + warn.map(w => ' · ' + w).join('\n'));
if (fail.length) { console.log(`\n✗ 拦下 ${fail.length} 条\n` + fail.map(f => ' ✗ ' + f).join('\n')); process.exit(1); }
console.log(STALE_ONLY ? '✓ 无"中文改了英文没跟上"的条目' : `✓ 全部闸过 · 段载荷已装配到 ${path.relative(ROOT, OUT)}/` + (EP1_ALT ? '（fixture：没碰正式 payload 与指纹）' : ''));
