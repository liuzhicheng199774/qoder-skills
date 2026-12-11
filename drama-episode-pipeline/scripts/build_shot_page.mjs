// 镜头审阅页生成器（段视图版）。口径（2026-10-22 登录 liblib.tv 实测后）：本页"卡片 + 时间轴/节奏表"对应 LibTV 画布顶栏的
// 「工作流 / 故事板」双视图里的**故事板**那一半（shots/EP1.json + payload/ 是工作流那一半）；节点标题直接印规格
// （他们的节点写"图片节点 5 · 2048 × 1152"）⇒ 我们的段卡标题行也跟着印 提交画幅 + 步数。抽屉/导出决定是我们自己的东西，他们没这两样。
// 卡片单位 = 段（SEG-N = 导演台的一次提交），段里的 [Shot N] 才是镜；图层镜（镜5/镜6）不进模型，单独成卡。
// 用法：node check.mjs && node build_shot_page.mjs   →  镜头审阅_EP1_1-10.html
// 规则：页面上你能改的只有中文行；英文是提交给导演台的载荷，只读 + 一键复制。改了中文没同步英文，check.mjs 会当场拦住。
import fs from 'node:fs';
import path from 'node:path';
import { loadVoices, resolveAudio, rateBands, simBands, anchorRate, lineRate } from './voices.mjs';

const ROOT = 'D:/comfyui/数字一鸣';
const V = loadVoices();   // 角色↔音色绑定层：段的 ref_audios 只登记 asset，路径与音色描述由这里解析
const EP = JSON.parse(fs.readFileSync(path.join(ROOT, 'shots/EP1.json'), 'utf8'));
const REP = JSON.parse(fs.readFileSync(path.join(ROOT, 'shots/report.json'), 'utf8'));
const G = JSON.parse(fs.readFileSync(path.join(ROOT, 'shots/glossary.json'), 'utf8'));
const OUT = path.join(ROOT, '镜头审阅_EP1_1-10.html');
const QOPEN = process.argv[2] || '';
const SECTIONS = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
const SEC_CN = {
  subject_definitions: '① 参考内容定义 subject_definitions',
  summary: '② 任务类型与总述 summary',
  retention_analysis: '③ 保留关系 retention_analysis',
  detailed_description: '④ 按播放顺序的主体描述 detailed_description',
  overall_soundscape: '⑤ 全片声音底 overall_soundscape',
  non_diegetic_music: '⑥ 只给观众听的配乐 non_diegetic_music',
};
const SCENES = [
  { id: 'SC0', name: '冷开场', time: '00:00–00:14' },
  { id: 'SC1', name: '第一场 加班三周', time: '00:14–00:40' },
];

const repOf = {};
for (const r of REP.report) repOf[r.key] = r;
const shotBy = Object.fromEntries(EP.shots.map(s => [s.key, s]));

// 规格徽标：照 LibTV 画布节点标题直接印分辨率的做法（实测 /canvas?spaceId=… 的节点写的是"图片节点 5 · 2048 × 1152"）。
// 目的只有一个 —— 一眼看出这次提交的是哪一档，防止"时长对上了但画幅/步数掉档"。
const resOf = str => ((str || '').match(/\d{3,4}\s*[x×]\s*\d{3,4}/) || ['—'])[0].replace(/[x]/, '×').replace(/\s/g, '');
const TIER = {
  name: '8 步 Turbo @768p（已下 LoRA，我推荐的中间档）',
  steps: 8,
  res: resOf(EP.canvas && EP.canvas.first_pass),
  deliver: resOf(EP.canvas && EP.canvas.deliver),
  shift: 'shift_video 6 / shift_audio 3',
};
const specOf = kind => kind === 'h3' ? `${TIER.res} · ${TIER.steps}步` : `${TIER.deliver} · 图层`;

// —— 卡片单位：段（进模型）+ 图层镜（不进模型），按成片里第一次出现的镜号排序 ——
const units = [];
for (const sg of EP.segments) {
  const r = repOf[sg.key] || {};
  const members = (sg.shots || []).map(k => shotBy[k]).filter(Boolean);
  units.push({
    kind: 'h3', key: sg.key, seg: sg.key, no: Math.min(...members.map(m => m.no)), nos: members.map(m => m.no),
    cn_title: sg.cn_title, scene: sg.scene, dur: sg.dur, frames: r.frames || null, realDur: r.realDur || null,
    mode: 'Ref2VA 六段 · 一次提交', spec: specOf('h3'),
    director: sg.director || '', rhythm: sg.rhythm || '',
    words: r.words || 0, ddWords: r.ddWords || 0, ddLines: r.ddLines || 0,
    anchorCounts: r.anchorCounts || {}, stateGroups: [...new Set(members.map(m => m.state_group).filter(Boolean))],
    refs: sg.refs || [],
    ref_audios: (sg.ref_audios || []).map(a => resolveAudio(V, a, ROOT)),
    negKeys: sg.neg || [], dialogue: sg.dialogue || [],
    risk: sg.risk || [], human: sg.human || [],
    members: members.map(m => ({
      key: m.key, no: m.no, cn_title: m.cn_title, i: m.shot_in_seg, cut_at: m.cut_at, span: m.span, span_real: m.span_real,
      anchors: m.anchors || [], state_group: m.state_group || null, director: m.director || '', layers: m.layers || [],
    })),
    secs: SECTIONS.map(n => ({ name: n, label: SEC_CN[n], cn: sg.sections[n].cn, en: sg.sections[n].en })),
    thumb: (sg.refs && sg.refs[0] && sg.refs[0].file) || '',
    enPay: r.enPay || '',
    warn: REP.warn.filter(w => w.startsWith(sg.key + '：')).map(w => w.slice(sg.key.length + 1)),
  });
}
for (const s of EP.shots.filter(x => x.kind === 'post')) {
  const r = repOf[s.key] || {};
  units.push({
    kind: 'post', key: s.key, seg: null, no: s.no, nos: [s.no], cn_title: s.cn_title, scene: s.scene,
    dur: s.dur, frames: null, realDur: null, mode: '后期图层（不进模型）', spec: specOf('post'),
    director: s.director || '', rhythm: '', words: 0, ddWords: 0, ddLines: 0,
    anchorCounts: {}, stateGroups: [], refs: s.refs || [], negKeys: [], dialogue: s.dialogue || [],
    risk: s.risk || [], human: s.human || [], members: [],
    layers: s.layers || [],
    layersReady: (s.layers || []).length > 0 && (s.layers || []).every(l => fs.existsSync(path.join(ROOT, l.file))),
    secs: [], thumb: (s.layers && s.layers[0] && s.layers[0].file) || '', enPay: '',
    warn: REP.warn.filter(w => w.startsWith(s.key + '：')).map(w => w.slice(s.key.length + 1)),
  });
}
units.sort((a, b) => a.no - b.no || a.key.localeCompare(b.key));

// —— 把闸16 的语速数字算给页面看 ——
//   尺子只有一份：bands 读 voices.json._语速.bands，计数与判级用 voices.mjs 的 unitsOf/lineRate/anchorRate，
//   和 check.mjs 里跑的是同一批函数，所以页面上那行数字不可能和闸的判定不一致。页面自己不再算任何阈值。
const RB = rateBands(V);
// 闸17 的嗓子身份尺子同理：阈值只读 voices.json._SIM.bands，数读 files.qc.sim（由 ~/.qoder-cn/skills/drama-episode-pipeline/scripts/run_sim.mjs 在 KS 上量出来写进去）。
const SB = simBands(V);
const hms = s => { const m = /(\d+):([\d.]+)/.exec(String(s || '')); return m ? +m[1] * 60 + parseFloat(m[2]) : null; };
const rnd = x => (typeof x === 'number' ? +x.toFixed(2) : null);
for (const u of units) {
  for (const a of u.ref_audios || []) {
    const R = anchorRate(V, a.asset, (a.qc || {}).asr_span);
    a.rate = {
      units: R.units, pause: R.pause, rs: R.render_seconds, need: rnd(R.need), fits: R.fits, empty: R.empty,
      density: rnd(R.density), span: (a.qc || {}).asr_span || null,
      cps: R.measured ? rnd(R.measured.cps) : null, grade: R.measured ? R.measured.grade : null,
    };
    // 闸17 的数也只是把 voices.json 里量好的余弦搬过来，判线用的阈值在此刻（构建期）从 _SIM.bands 取。
    const S = (a.qc || {}).sim;
    a.sim = S === undefined ? null : {
      has: !!S, vs_prev: S ? S.vs_prev : null, floor: SB.vs_prev_floor,
      ok: !!(S && typeof S.vs_prev === 'number' && S.vs_prev >= SB.vs_prev_floor),
      cross: S ? Object.entries(S.cross || {}).map(([k, x]) => k + ' ' + Number(x).toFixed(4)).join(' · ') : '',
      self_min: S ? S.self_min : null, zero: SB.self_zero, at: S ? S.at : null,
    };
  }
  for (const d of u.dialogue || []) {
    const t0 = hms(d.at), t1 = hms(d.ends);
    const span = t0 !== null && t1 !== null ? t1 - t0 : 0;
    const L = lineRate(d.cn, span, RB);
    d.rate = { units: L.units, span: rnd(span), cps: rnd(L.cps), grade: L.grade, need: rnd(L.secAtLo), atHi: rnd(L.secAtHi) };
  }
}

// —— 时间轴的成片序列：块=镜，段=块上方的括号 ——
const film = EP.shots.map(s => {
  const dg = s.kind === 'h3' ? (repOf[s.seg] || {}).dialogue || [] : [];
  return {
    unit: s.kind === 'h3' ? s.seg : s.key, shot: s.key, no: s.no, title: s.cn_title, kind: s.kind,
    dur: s.kind === 'h3' ? s.span : s.dur, cut_at: s.cut_at || null, i: s.shot_in_seg || null,
    seg: s.seg || null, dialogue: dg.filter(d => d.shot === s.shot_in_seg).map(d => d.id),
  };
});

const segUnits = units.filter(u => u.kind === 'h3');
const totalDur = segUnits.reduce((a, u) => a + u.dur, 0);
const totalReal = segUnits.reduce((a, u) => a + (u.realDur || 0), 0);
const totalFrames = segUnits.reduce((a, u) => a + (u.frames || 0), 0);
// 实测尺子（见项目记忆）：25 步 @0.5MP(960×544) ≈ 25.13 s/it @294 帧，成本随帧数近线性
const cost = (steps, mp) => (totalFrames / 294) * 25.13 * steps * mp;
const META = {
  ep: EP.ep, title: EP.title, global: EP.global, scenes: SCENES, secLabels: SEC_CN,
  counts: { units: units.length, segs: segUnits.length, post: units.length - segUnits.length, h3shots: EP.shots.filter(s => s.kind === 'h3').length, shots: EP.shots.length },
  totalDur, totalReal, totalFrames, fps: EP.fps,
  cost: {
    p50_25: Math.round(cost(25, 1)), p50_8step768: Math.round(cost(8, 2.06)), p50_4step544: Math.round(cost(4, 1)),
    note: '按 10-18 一采实测折算：294 帧 / 25 步 / 960×544 = 10:28，每步耗时随帧数近线性；768p(1344×768≈1.03MP) 按 2.06 倍像素计。那一轮 989 帧整轮实际跑了 42:11（含模型加载与显存 offload），所以下面三个数请按 +15% 报预算。'
  },
};

const DBJSON = JSON.stringify({ units, film, meta: META, neg: G['负向提示词'] });

const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>《数字一鸣》EP1 镜1–10 · 5 段提交（中文可改 / 英文提交）</title>
<style>
:root{--bg:#0f1113;--fg:#e8eaed;--mut:#9aa0a6;--line:#262a2e;--hi:#4a9eff;--ok:#3ddc84;--bad:#ff6b6b;--warn:#f0b755;--card:#15181b;--post:#8b6fd6}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.65 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
header{position:sticky;top:0;z-index:20;background:rgba(15,17,19,.96);backdrop-filter:blur(8px);border-bottom:1px solid var(--line);padding:12px 20px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
header h1{font-size:15px;margin:0;font-weight:600;letter-spacing:.5px}
.stat{color:var(--mut);font-size:12.5px}
button.act{background:var(--hi);color:#fff;border:0;border-radius:6px;padding:6px 12px;font-size:12.5px;cursor:pointer}
button.gh{background:transparent;color:var(--mut);border:1px solid var(--line);border-radius:6px;padding:6px 12px;font-size:12.5px;cursor:pointer}
button.gh.on{color:var(--fg);border-color:var(--hi);background:rgba(74,158,255,.1)}
.chips{display:flex;gap:6px;flex-wrap:wrap;padding:10px 20px;border-bottom:1px solid var(--line)}
.chip{font-size:12px;color:var(--mut);border:1px solid var(--line);border-radius:20px;padding:3px 11px;cursor:pointer}
.chip.on{color:#fff;border-color:var(--hi);background:rgba(74,158,255,.18)}
main{padding:18px 20px 60px}
.brief{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-bottom:16px}
.brief h4{margin:0 0 8px;font-size:12.5px;color:var(--mut);letter-spacing:1px}
.brief p{margin:0 0 8px;font-size:12.8px;color:#c8ccd0}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th,td{border-bottom:1px solid var(--line);padding:7px 9px;text-align:left;vertical-align:top}
th{color:var(--mut);font-weight:500;font-size:11.5px}
td.no{color:var(--bad)}td.yes{color:var(--ok)}
code{background:#0c0e10;border:1px solid var(--line);border-radius:4px;padding:1px 5px;font-size:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(400px,1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden;cursor:pointer;transition:border-color .15s}
.card:hover{border-color:#3b4650}
.card .thumb{position:relative;background:#000;height:0;padding-top:56.25%}
.card .thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.card .body{padding:12px 14px}
.card h3{margin:0 0 6px;font-size:14.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tag{font-size:10.5px;padding:2px 7px;border-radius:4px;font-weight:400}
.tag.h3{background:#23324a;color:#8ab4f8}.tag.post{background:#2b2540;color:#b6a5f0}
.badge{font-size:10.5px;padding:2px 8px;border-radius:10px}
.b-ok{background:rgba(61,220,132,.16);color:var(--ok)}.b-wait{background:rgba(154,160,166,.16);color:var(--mut)}
.b-fix{background:rgba(240,183,85,.16);color:var(--warn)}.b-key{background:rgba(255,107,107,.16);color:var(--bad)}
.spec{font-size:10.5px;padding:2px 7px;border-radius:4px;border:1px solid #2f3a44;color:#8fa6ba;font-family:ui-monospace,Consolas,monospace;letter-spacing:.3px;font-weight:400}
.meta{color:var(--mut);font-size:12px;display:flex;gap:10px;flex-wrap:wrap;margin-top:6px}
.cuts{margin-top:8px;font-size:11.5px;color:#8fa6ba;font-family:ui-monospace,Consolas,monospace}
#drawer{position:fixed;inset:0;background:rgba(0,0,0,.6);display:none;z-index:40}
#drawer.on{display:block}
#panel{position:absolute;right:0;top:0;bottom:0;width:min(1320px,97vw);background:#101315;border-left:1px solid var(--line);overflow:auto;padding:20px 24px 60px}
#panel h2{margin:0 0 4px;font-size:17px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
#panel .close{position:absolute;right:18px;top:16px}
.sec{margin-top:20px;border-top:1px solid var(--line);padding-top:14px}
.sec h4{margin:0 0 10px;font-size:12.5px;color:var(--mut);font-weight:600;letter-spacing:1px}
.rowpair{display:grid;grid-template-columns:1fr 1fr;gap:12px;border:1px solid var(--line);border-radius:8px;padding:8px;margin-bottom:8px;background:#0d0f11}
.rowpair.edit{border-color:var(--warn)}
.rowpair .rn{font-size:10.5px;color:var(--mut);letter-spacing:.5px;margin-bottom:4px;display:flex;justify-content:space-between}
textarea{width:100%;min-height:52px;background:#0a0c0d;border:1px solid var(--line);border-radius:6px;color:var(--fg);padding:8px;font:12.8px/1.7 "Microsoft YaHei",sans-serif;resize:vertical}
textarea:focus{outline:none;border-color:var(--warn)}
pre{white-space:pre-wrap;word-break:break-word;background:#0a0c0d;border:1px solid var(--line);border-radius:6px;padding:8px;font-size:12px;line-height:1.7;color:#cfd4d9;margin:0;max-height:300px;overflow:auto}
.pay{white-space:pre-wrap;background:#0c0e10;border:1px solid var(--line);border-radius:8px;padding:14px;font-size:12.2px;line-height:1.8;color:#d6dbe0;max-height:420px;overflow:auto}
.ctrl{display:flex;gap:14px;align-items:center;margin-top:14px;flex-wrap:wrap}
.ctrl label{display:flex;gap:6px;align-items:center;font-size:13px;cursor:pointer}
.ctrl input.note{flex:1;min-width:300px;background:#0c0e10;border:1px solid var(--line);border-radius:6px;color:var(--fg);padding:8px 10px;font-size:13px}
.refl{display:flex;gap:8px;flex-wrap:wrap}
.refl a{font-size:11.5px;border:1px solid var(--line);border-radius:6px;padding:3px 8px;color:#b9c0c6;text-decoration:none}
.refl a:hover{border-color:var(--hi);color:var(--hi)}
ul.anch{margin:0;padding-left:18px;font-size:12.5px;color:#c8ccd0}ul.anch li{margin:3px 0}
.tl{width:100%;background:#0c0e10;border:1px solid var(--line);border-radius:12px;padding:14px;overflow:auto}
.tlegend{display:flex;gap:16px;font-size:11.5px;color:var(--mut);margin-top:10px;flex-wrap:wrap}
.tlegend i{display:inline-block;width:12px;height:9px;border-radius:2px;margin-right:5px;vertical-align:1px}
.negbox{white-space:pre-wrap;background:#1a1013;border:1px solid #3a2530;border-radius:8px;padding:10px 12px;font-size:12px;line-height:1.8;color:#e0b4b4}
#out{white-space:pre-wrap;background:#0c0e10;border:1px solid var(--line);border-radius:8px;padding:12px;font-family:ui-monospace,Consolas,monospace;font-size:12px;display:none;margin:14px 20px}
.foot{color:var(--mut);font-size:12.5px;padding:16px 20px;border-top:1px solid var(--line);margin-top:20px}
#lib.on{display:grid}#lib{display:grid}#tlwrap{display:none}#tlwrap.on{display:block}
</style></head><body>
<header>
  <h1>《数字一鸣》EP1 · 镜1–10 = ${META.counts.segs} 段提交</h1>
  <span class="stat" id="stat"></span>
  <button class="gh on" id="bLib" onclick="view('lib')">段卡</button>
  <button class="gh" id="bTl" onclick="view('tl')">时间轴与节奏</button>
  <span style="flex:1"></span>
  <a class="gh" style="text-decoration:none;display:inline-block;line-height:20px" href="资产管理.html">→ 资产层（角色/场景）</a>
  <button class="act" onclick="exp()">导出决定（中文改动＋确认/重抽）</button>
  <button class="gh" onclick="location.reload()">手动刷新</button>
  <button class="gh" onclick="clr()">清空勾选</button>
</header>
<div class="chips" id="chips"></div>
<main>
  <div class="brief">
    <h4>这一页在管什么</h4>
    <p><b>卡片单位是"段"，不是"镜"。</b>一段 = 导演台里的一次提交（一次任务、一个文本框、一个 durationSec）；段里的 <code>[Shot N]</code> 才是镜。${META.counts.segs} 段装 ${META.counts.h3shots} 镜，另外 ${META.counts.post} 镜（镜5 黑屏白字、镜6 片名）是后期图层 —— 要观众读的中文字一律不经视频模型，这是实测过的坑，不是保守。</p>
    <p>中文行是你唯一要改的东西；右边英文是提交给 H3 导演台的载荷（六段 Ref2VA 结构，只读）。改完中文点"导出决定"，把 <code>镜头决定_EP1.json</code> 粘回给我 —— <code>check.mjs</code> 会逐段逐行比对中英指纹，中文动了而英文没跟上会当场拦下并点名到第几行，不会出现"页面上看着对、提交进去是旧的"。</p>
    <p>为什么合段：官方口径 H3 只吃 <b>4–15 秒的整数</b>，而<b>只有段边界是准的</b>（一采实测段内切点漂向"早"，段2 早 1.08s、段4 早 1.29s）。所以每条切点前留 1.3s 出血、台词必须在自己的镜内说完，这些都由闸按声明的 <code>cut_at/span/at/ends</code> 复算，不靠我口头保证。</p>
    <p>采样成本账（${META.cost.note}）：<b>25 步 @960×544 ≈ ${Math.round(META.cost.p50_25 / 60 * 10) / 10} 分钟</b>；<b>已下的 8 步 Turbo @${TIER.res} ≈ ${Math.round(META.cost.p50_8step768 / 60 * 10) / 10} 分钟</b>；若再下 544p 的 4 步 ref2v LoRA ≈ ${Math.round(META.cost.p50_4step544 / 60 * 10) / 10} 分钟。出片顺序按你定的走：先 8 步加速只验画面内容 → 调提示词 → 25 步不加速正式首采 → 看质量决定二采。</p>
    <p>每张卡标题上那个 <span class="spec">${specOf('h3')}</span> 徽标 = 这次提交实际要用的画幅与步数（图层镜标交付规格 <span class="spec">${specOf('post')}</span>）。当前按 <b>${TIER.name}</b> 计，改档就改本文件顶部的 <code>TIER</code> 一处，页面与节奏表跟着一起变 —— 徽标存在的唯一理由是"时长反算稳定但规格掉档"这类错只能靠眼睛在提交前拦住。</p>
  </div>
  <div class="grid" id="lib"></div>
  <div id="tlwrap"></div>
</main>
<div class="foot">本页<b>不自动刷新</b>（看图时刷会打断）。数据源：<code>shots/EP1.json</code>（中文源，segments 为提交单位）· <code>shots/glossary.json</code>（中英同步的唯一依据）· <code>shots/payload/&lt;段&gt;.en.txt</code> 与 <code>&lt;段&gt;.submit.json</code>（装配好的英文 + 提交参数）。闸拦了什么、还剩什么靠人：每张卡的"风险"和"要你亲眼看"两栏。形态对应关系（10-22 登录后实测 liblib.tv 画布）：这一页 = 他们顶栏「工作流 / <b>故事板</b>」双视图的故事板侧 + 我们自己加的抽屉与导出决定；他们有的<b>素材库 / 角色造型室 / 生成历史</b>三个入口，我们分别对应 <code>ui/</code>+<code>assets/</code>、<code>资产管理.html</code>、<code>assets/ep1_manifest.json</code>。</div>
<div id="drawer" onclick="if(event.target===this)close1()"><div id="panel"></div></div>
<div id="out"></div>
<script>
const DB=${DBJSON};
const KEY='ym_ep1_segs_v1';
let st={}; try{st=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}
let filter='全部',curKey=null;
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
// 语速数字的染色：grade 是闸16 生成页面时算好的（red/soft/green），这里只挑颜色，不重算阈值。
function rateTxt(cps,grade,detail){
  const c=grade==='green'?'var(--ok)':grade==='soft'?'var(--warn)':grade==='red'?'var(--bad)':'var(--mut)';
  return '<span style="color:'+c+';font-size:11.5px">语速 '+(cps==null?'算不出（缺跨度探针）':cps+' 字/秒')+'</span>'+
    '<span style="color:var(--dim);font-size:11px"> · '+detail+'</span>';
}
// 闸17 的嗓子身份：a.sim 是生成页面时从 voices.json 的 files.qc.sim 搬过来的数，线（floor）也是那时从 _SIM.bands 取的，
// 这一段只排版，不再判任何东西——所以页面上的颜色和闸的判定不可能对不上。
function simHtml(s){
  if(!s) return '';
  if(!s.has) return '<br><span style="color:var(--warn);font-size:11px">嗓子身份（闸17）没量过 —— 跑 <code>node ~/.qoder-cn/skills/drama-episode-pipeline/scripts/run_sim.mjs</code></span>';
  var t='<br><span style="color:'+(s.ok?'var(--ok)':'var(--bad)')+';font-size:11px">嗓子身份（闸17）'+
    (s.vs_prev==null?'：这一版没有可比的上一条同角色产物（首版）'
      :'：与上一版产物 <b>'+s.vs_prev.toFixed(4)+'</b>（线 '+s.floor+(s.ok?'，过':'，<b>掉线：回来的嗓子换了人</b>')+'）')+
    '</span><span style="color:var(--dim);font-size:11px">'+(s.cross?' · 其他嗓子 '+s.cross:'')+'</span>';
  return t;
}
function edits(k){return (st[k]||{}).cn||{}}
function cnOf(u,secName,i){const e=edits(u.key);return (e[secName]&&e[secName][i]!=null)?e[secName][i]:secArr(u,secName).cn[i]}
function secArr(u,n){return u.secs.find(x=>x.name===n)||{cn:[],en:[]}}
function nEdit(k){const e=edits(k);let n=0;for(const s in e)for(const i in e[s])if(e[s][i]!=null)n++;return n}
function nosLabel(u){return u.kind==='h3'?'镜'+u.nos.join('+'):'镜'+u.no}
function badge(u){
  const k=st[u.key]||{};
  if(k.mode==='reroll')return {t:'待重抽',c:'b-fix'};
  if(k.mode==='confirm')return {t:'已确认',c:'b-ok'};
  if(nEdit(u.key))return {t:'中文已改 '+nEdit(u.key)+' 行',c:'b-key'};
  if(u.kind==='post')return {t:u.layersReady?'图层齐·待你确认':'图层镜·待建齐',c:u.layersReady?'b-wait':'b-fix'};
  if(u.warn.length)return {t:'闸提醒 '+u.warn.length+' 条',c:'b-fix'};
  return {t:'待你审',c:'b-wait'};
}
function renderChips(){
  const cs=['全部','生成段','图层镜','中文已改','待重抽','已确认'];
  document.getElementById('chips').innerHTML=cs.map(c=>'<span class="chip '+(c===filter?'on':'')+'" onclick="setF(\\''+c+'\\')">'+c+'</span>').join('');
}
function passF(u){
  const b=badge(u).t;
  return filter==='全部'||(filter==='生成段'&&u.kind==='h3')||(filter==='图层镜'&&u.kind==='post')
    ||(filter==='中文已改'&&nEdit(u.key))||(filter==='待重抽'&&b==='待重抽')||(filter==='已确认'&&b==='已确认');
}
function thumb(u){
  if(!u.thumb)return '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#666;font-size:12.5px">图层规格：'+esc((u.layers||[]).map(l=>l.file.replace(/^.*[\\\\/]/,'').slice(0,18)).join(' · ')||'待建')+'</div>';
  return '<img src="'+esc(u.thumb)+'" loading="lazy" alt="">';
}
function cutLine(u){
  if(u.kind!=='h3')return '';
  return '<div class="cuts">'+u.members.map(m=>'Shot'+m.i+' @'+m.cut_at+' 占'+m.span+'s').join(' → ')+'　·　切点前留 ≥1.3s 出血</div>';
}
function nLayers(u){return (u.layers||[]).length||((u.members||[]).reduce((a,m)=>a+(m.layers||[]).length,0));}
function renderLib(){
  document.getElementById('lib').innerHTML=DB.units.filter(passF).map(u=>{
    const b=badge(u);
    return '<div class="card" onclick="open1(\\''+u.key+'\\')"><div class="thumb">'+thumb(u)+'</div><div class="body">'+
      '<h3><span class="tag '+(u.kind==='h3'?'h3':'post')+'">'+(u.kind==='h3'?u.seg:'图层')+'</span>'+nosLabel(u)+' '+esc(u.cn_title)+' <span class="spec">'+esc(u.spec)+'</span><span class="badge '+b.c+'">'+b.t+'</span></h3>'+
      '<div class="meta"><span>'+(u.frames?u.frames+' 帧 · 提交 '+u.dur+'s（网格实长 '+u.realDur.toFixed(3)+'s）':u.dur+'s')+'</span><span>'+u.mode+'</span>'+(u.frames?'<span>'+u.ddWords+' 词/'+u.ddLines+' 行</span>':'')+(u.stateGroups.length?'<span style="color:var(--warn)">'+esc(u.stateGroups.join('、'))+'</span>':'')+'</div>'+
      '<div class="meta"><span>'+esc((u.refs||[]).map(r=>r.label).join(' ')||'无参考图')+'</span><span>台词 '+(u.dialogue||[]).length+'</span><span>图层 '+nLayers(u)+' 张</span></div>'+
      cutLine(u)+
      '<div style="margin-top:8px;font-size:12.2px;color:#c8ccd0;border-left:2px solid var(--line);padding-left:9px">'+esc((u.director||'').slice(0,110))+'…</div>'+
      '</div></div>';
  }).join('')||'<div class="stat" style="padding:20px">没有符合筛选的卡片</div>';
}
function setF(c){filter=c;renderChips();renderLib()}
function open1(k){
  const u=DB.units.find(x=>x.key===k);if(!u)return;
  curKey=k;const b=badge(u),cur=st[k]||{};
  let h='<button class="gh close" onclick="close1()">关闭 ✕</button>'+
   '<h2><span class="tag '+(u.kind==='h3'?'h3':'post')+'">'+(u.kind==='h3'?u.seg+'（一次提交）':'后期图层')+'</span>'+nosLabel(u)+' '+esc(u.cn_title)+' <span class="spec">'+esc(u.spec)+'</span><span class="badge '+b.c+'">'+b.t+'</span></h2>'+
   '<div class="meta"><span>'+(u.frames?u.frames+' 帧 · durationSec 填 '+u.dur+'（网格实长 '+u.realDur.toFixed(3)+'s）· 24fps':'只出图层 '+u.dur+'s')+'</span><span>'+u.mode+'</span><span>提交档：${TIER.name} · ${TIER.shift}</span><span>场次 '+esc(u.scene)+'</span>'+(u.ddWords?'<span>英文 '+u.words+' 词，描述段 '+u.ddWords+' 词 / '+u.ddLines+' 行</span>':'')+'</div>'+
   '<div class="sec"><h4>导演意图（改剧本改这里，中文）</h4><p style="margin:0;font-size:13px;color:#d6dbe0">'+esc(u.director)+'</p></div>';
  if(u.kind==='h3'&&u.rhythm)h+='<div class="sec"><h4>这一段的节奏（为什么合这几镜）</h4><p style="margin:0;font-size:13px;color:#d6dbe0">'+esc(u.rhythm)+'</p></div>';
  if(u.kind==='h3'){
    h+='<div class="sec"><h4>段内镜与切点（只有段边界是准的；每个切点前已有 ≥1.3s 出血，闸10 按声明值复算）</h4><table><tr><th style="width:8%">[Shot]</th><th style="width:8%">镜</th><th style="width:36%">内容</th><th style="width:11%">切点</th><th style="width:12%">占时</th><th style="width:25%">锚点 / 同机位组</th></tr>'+
      u.members.map(m=>'<tr><td>Shot '+m.i+'</td><td>镜'+m.no+'</td><td>'+esc(m.cn_title)+(m.director?'<br><span style="color:var(--mut);font-size:11.5px">'+esc(m.director.slice(0,64))+'…</span>':'')+'</td><td>'+esc(m.cut_at)+'</td><td>'+m.span+'s'+(m.span_real!==m.span?' <span style="color:var(--mut)">→'+m.span_real+'s</span>':'')+'</td><td>'+esc((m.anchors||[]).join('、'))+(m.state_group?'<br><span style="color:var(--warn);font-size:11.5px">'+esc(m.state_group)+'</span>':'')+'</td></tr>').join('')+'</table></div>';
  }
  if(u.warn.length)h+='<div class="sec"><h4>闸的提醒</h4><ul class="anch">'+u.warn.map(w=>'<li style="color:var(--warn)">'+esc(w)+'</li>').join('')+'</ul></div>';
  const memLayers=u.kind==='h3'?u.members.flatMap(m=>(m.layers||[]).map(l=>Object.assign({shotNo:m.no},l))):(u.layers||[]);
  if((u.refs||[]).length||memLayers.length)h+='<div class="sec"><h4>引用（点开看原件）</h4><div class="refl">'+
    (u.refs||[]).map(r=>'<a href="'+esc(r.file)+'" target="_blank">'+esc(r.label)+' '+esc(r.file.replace(/^.*[\\\\/]/,''))+'</a>').join('')+
    memLayers.map(l=>'<a href="'+esc(l.file)+'" target="_blank">镜'+l.shotNo+'@'+esc(l.at)+' '+esc(l.file.replace(/^.*[\\\\/]/,'').slice(0,26))+'</a>').join('')+'</div>'+
    '<ul class="anch" style="margin-top:8px">'+memLayers.map(l=>'<li>镜'+l.shotNo+' '+esc(l.file.replace(/^.*[\\\\/]/,''))+'：'+esc(l.note)+'</li>').join('')+'</ul></div>';
  if((u.ref_audios||[]).length)h+='<div class="sec"><h4>音色锚点（<code>&lt;Audio N&gt;</code>：只参照声色，锚点里的句子与信号都不进目标视频；提交时挂在该段的"参考音频"里，顺序按编号。<b>嗓子挂在角色上</b>，本表由 <code>shots/voices.json</code> 解析出来，不在这里改）</h4><table><tr><th style="width:7%">标签</th><th style="width:7%">说话人</th><th style="width:13%">绑定的角色</th><th style="width:25%">这条锚点是什么</th><th style="width:22%">试听（本地 wav，点播放）</th><th style="width:26%">实测（闸14 读的数）</th></tr>'+
    u.ref_audios.map(a=>{
      const q=a.qc;
      const ok=q&&q.pass_audio&&q.pass_ratio;
      const meas=q?'<span style="color:'+(ok?'#57c785':'#e6b04a')+'">'+q.seconds.toFixed(2)+'s · '+(q.sr/1000)+'kHz/'+(q.ch===2?'立体声':q.ch+'声道')+' · peak '+q.peak_dbfs+' dBFS · rms '+q.rms_dbfs+' dBFS · ASR 对齐 '+(q.asr_ratio*100).toFixed(0)+'%</span>'+
        (q.asr_ratio<1?'<br><span style="color:var(--dim);font-size:11px">回读「'+esc(q.asr_got)+'」<br>要的是「'+esc(q.asr_expect)+'」</span>':'')+
        (a.rate?'<br>'+rateTxt(a.rate.cps,a.rate.grade,a.rate.units+' 个开口单位 ÷ 说满 '+(a.rate.span!=null?a.rate.span+'s':'—'))+
          '<br><span style="color:'+(a.rate.fits?'var(--dim)':'var(--bad)')+';font-size:11px">窗 '+a.rate.rs+'s：这句按 ${RB.anchor_cps} 字/秒 + '+a.rate.pause+' 个气口要 '+a.rate.need+'s'+(a.rate.fits?'，装得下':'，<b>装不下，会被说截</b>')+(a.rate.empty?'；窗里偏空（密度 '+a.rate.density+'）':'')+' · 绿区 ${RB.lo}–${RB.hi}，红线 &lt;${RB.min} 或 &gt;${RB.max}</span>':'')+simHtml(a.sim)+
        '<br><span style="color:var(--dim);font-size:11px">'+esc(a.local)+' · KS input/'+esc(a.remote)+'</span>'
        :'<span style="color:#e6b04a">还没测（跑 shots/pull_voice.mjs --measure 与 shots/record_voice_qc.mjs）</span>';
      return '<tr><td>'+esc(a.label)+'</td><td>'+esc(a.sp)+'</td><td>'+esc(a.asset)+' '+esc(a.name_cn)+'</td><td>'+esc(a.role)+'</td><td>'+(a.ready?'<audio controls preload="none" src="'+esc(a.local)+'" style="width:100%;height:31px"></audio>':'<span style="color:#e6b04a">文件不在本地</span>')+'</td><td>'+meas+'</td></tr>';
    }).join('')+'</table>'+
    '<div class="ctrl">生成它的工作流：<a href="'+esc('H3音色锚点_EP1.json')+'" target="_blank">H3音色锚点_EP1.json</a>（由 shots/voices.json 出；10-22 已提交 KS 并 success，prompt_id <code>21dfa008-335c-4fb1-a6d8-0f39c0ee5655</code>，3.5 分钟；产物已转 32kHz 立体声 wav 落在 KS <code>input/ep1/voice/</code>）· 嗓子与锚点句在 <a href="'+esc('shots/voices.json')+'" target="_blank">shots/voices.json</a> 里改，别在提示词里另写一遍。<b>分不分得开只有你耳朵判</b>：这一段挂的是 <code>&lt;Audio 1&gt;</code> 王宏伟 与 <code>&lt;Audio 2&gt;</code> 数字一鸣，A02 真人一鸣的锚点这一段没用到（他这集不出声），两份要 AB 对比请去 <a href="资产管理.html" target="_blank">资产管理.html</a> 的 A02 角色卡，那里 真人 / 数字替身 两条挨着放（浏览器要是拦住 <code>file://</code> 的音频不放，就照"实测"那列的路径双击文件听）。<b>闸17 只拦"根本不是这副嗓子"</b>：它拿这一版产物与上一版同角色产物比 WavLM 余弦（线 ${SB.vs_prev_floor}），掉到线下就是换了人；但标定实测（<code>voices.json._SIM.结论</code>）显示同身份跨产物本身就有 0.89–0.97、两个不同男声也落在 0.87–0.95，所以"本体与替身听不听得开"这把尺子量不了，那条 soft 提醒会一直在，直到你的耳朵点头。</div></div>';
  if((u.dialogue||[]).length)h+='<div class="sec"><h4>台词（原文双语都保持中文，语言标记 [Chinese]；尾音距下一切点 ≥1.3s 由闸10 拦；语速一列是闸16 按"开口单位 ÷ at→ends 窗口"算的，绿区 ${RB.lo}–${RB.hi} 字/秒，红线 &lt;${RB.min} 或 &gt;${RB.max}，单句超 ${RB.line_max} 字直接拦）</h4><table><tr><th style="width:6%">ID</th><th style="width:7%">Shot</th><th style="width:26%">谁在说、怎么说</th><th style="width:27%">原文</th><th style="width:7%">起</th><th style="width:7%">尾</th><th style="width:20%">语速（闸16）</th></tr>'+
    u.dialogue.map(d=>'<tr><td>'+esc(d.id)+'</td><td>'+esc(d.shot)+'</td><td>'+esc(d.who)+'</td><td>'+esc(d.cn)+'</td><td>'+esc(d.at)+'</td><td>'+esc(d.ends)+'</td><td>'+(d.rate?rateTxt(d.rate.cps,d.rate.grade,d.rate.units+' 字 ÷ 窗口 '+d.rate.span+'s')+(d.rate.grade==='red'||d.rate.grade==='soft'?'<br><span style="color:var(--dim);font-size:11px">'+(d.rate.cps>${RB.hi}?'这句要念得下，ends 至少放到 '+d.rate.atHi+'s 之后（'+d.rate.units+'÷${RB.hi}）':'收到 '+d.rate.need+'s 就进绿区')+'</span>':''):'<span style="color:var(--mut);font-size:11px">at/ends 不是时间码，算不出</span>')+'</td></tr>').join('')+'</table></div>';
  if(u.secs.length){
    h+='<div class="sec"><h4>六段 · 左中文可改，右英文提交（段级：一次粘进导演台一个文本框）</h4>'+u.secs.map(sec=>
      '<div style="margin:14px 0 6px;font-size:12px;color:var(--hi)">'+esc(sec.label)+'（'+sec.cn.length+' 行，中英逐行对齐）</div>'+
      sec.cn.map((_,i)=>{
        const now=cnOf(u,sec.name,i),dirty=now!==sec.cn[i];
        return '<div class="rowpair'+(dirty?' edit':'')+'"><div><div class="rn"><span>中文 第'+(i+1)+'行'+(dirty?' · 已改':'')+'</span></div>'+
          '<textarea oninput="setC(\\''+u.key+'\\',\\''+sec.name+'\\','+i+',this.value)">'+esc(now)+'</textarea></div>'+
          '<div><div class="rn"><span>英文（只读，由中文同步而来）</span></div><pre>'+esc(sec.en[i])+'</pre></div></div>';
      }).join('')).join('')+
      '<div class="ctrl"><span class="stat">改过的行会标黄。英文不许手改，只由中文同步而来 —— 粘回决定我按行重写英文再跑闸。</span></div></div>';
    h+='<div class="sec"><h4>装配好的英文载荷（这就是丢进导演台该段文本框的全文）</h4>'+
      '<div class="ctrl"><button class="act" onclick="cpk(\\''+u.key+'\\')">复制英文</button>'+
      '<span class="stat">同一段也存在 <code>shots/payload/'+esc(u.key)+'.en.txt</code>，浏览器拦复制就开那个文件；提交参数在 <code>'+esc(u.key)+'.submit.json</code></span></div>'+
      '<div class="pay" id="pay">'+esc(u.enPay)+'</div></div>';
    h+='<div class="sec"><h4>负向提示词（只读）—— 10-22 源码实测：导演台这一段根本不进模型，别把它当护栏</h4>'+
      '<div class="ctrl"><button class="gh" onclick="cpn(\\''+u.key+'\\')">复制负向</button><span class="stat">键：'+esc((u.negKeys||[]).join(' + '))+' ｜ negativePrompt 只被存进 SegmentPlan（plan.py:240），run_minimax_conditioning 恒返回 negative=[]（nodes/conditioning.py:108-180），官方 MiniMaxH3ReferenceToVideo.execute 没有 negative 形参 ⇒ 要挡的东西只有两条路：写成正向段的对立面，或后期修补</span></div>'+
      '<div class="negbox">'+esc(negOf(u))+'</div></div>';
  } else {
    h+='<div class="sec"><h4>图层规格（这一镜不进模型）</h4><ul class="anch">'+(u.layers||[]).map(l=>'<li><b>'+esc(l.at)+'</b> '+esc(l.file)+' —— '+esc(l.note)+'</li>').join('')+'</ul></div>';
  }
  const anks=Object.keys(u.anchorCounts||{});
  if(anks.length)h+='<div class="sec"><h4>锚点存活度（英文里实际写了几次；≥2 才稳）</h4><ul class="anch">'+anks.map(a=>'<li>'+esc(a)+' · '+u.anchorCounts[a]+' 次</li>').join('')+'</ul></div>';
  h+='<div class="sec"><h4>风险（我知道会出问题的地方）</h4><ul class="anch">'+(u.risk.map(r=>'<li style="color:#f0c674">'+esc(r)+'</li>').join('')||'<li>无</li>')+'</ul>'+
     '<h4 style="margin-top:14px">要你亲眼看（自动化测不出来）</h4><ul class="anch">'+(u.human.map(r=>'<li>'+esc(r)+'</li>').join('')||'<li>无</li>')+'</ul></div>'+
     '<div class="ctrl"><label><input type="radio" name="m_'+u.key+'" value="confirm" '+(cur.mode==='confirm'?'checked':'')+' onchange="mode(\\''+u.key+'\\',\\'confirm\\')"> ✅ 这段提示词可以下采样</label>'+
     '<label><input type="radio" name="m_'+u.key+'" value="reroll" '+(cur.mode==='reroll'?'checked':'')+' onchange="mode(\\''+u.key+'\\',\\'reroll\\')"> 🔁 重出</label>'+
     '<input class="note" placeholder="要改哪里写清楚：画面/运镜/台词/节奏，哪一项、改成什么" value="'+esc(cur.note||'')+'" oninput="note(\\''+u.key+'\\',this.value)"></div>';
  document.getElementById('panel').innerHTML=h;
  document.getElementById('drawer').classList.add('on');
}
function negOf(u){return (u.negKeys||[]).map(k=>DB.neg[k]||'').filter(Boolean).join(', ')}
function setC(k,secName,i,v){const s=st[k]||(st[k]={});const cn=s.cn||(s.cn={});const g=cn[secName]||(cn[secName]={});
  const orig=DB.units.find(x=>x.key===k).secs.find(x=>x.name===secName).cn[i];
  if(v===orig)delete g[i];else g[i]=v;save();}
function mode(k,v){st[k]=st[k]||{};st[k].mode=v;save()}
function note(k,v){st[k]=st[k]||{};st[k].note=v;localStorage.setItem(KEY,JSON.stringify(st));paintStat()}
function save(){localStorage.setItem(KEY,JSON.stringify(st));paintStat();renderChips();renderLib();if(curKey)open1(curKey)}
function close1(){document.getElementById('drawer').classList.remove('on');curKey=null;renderLib();renderTl()}
function cpk(k){
  const t=DB.units.find(x=>x.key===k).enPay;
  const ta=document.createElement('textarea');ta.value=t;document.body.appendChild(ta);ta.select();
  let ok=false;try{ok=document.execCommand('copy')}catch(e){}
  if(navigator.clipboard)navigator.clipboard.writeText(t).catch(()=>{});
  flash(ok?'已复制 '+k+' 的英文载荷（'+t.split(/\\s+/).length+' 词）':'复制按钮被浏览器拦了，请直接打开 payload/'+k+'.en.txt 全选');
}
function cpn(k){
  const t=negOf(DB.units.find(x=>x.key===k));
  const ta=document.createElement('textarea');ta.value=t;document.body.appendChild(ta);ta.select();
  let ok=false;try{ok=document.execCommand('copy')}catch(e){}
  if(navigator.clipboard)navigator.clipboard.writeText(t).catch(()=>{});
  flash(ok?'已复制 '+k+' 的负向提示词（'+t.split(/[,，]\\s*/).length+' 条）':'复制被拦了，请直接全选上面那段文本');
}
function flash(m){const o=document.getElementById('out');o.style.display='block';o.textContent=m}
function paintStat(){
  const e=DB.units.reduce((a,u)=>a+nEdit(u.key),0);
  const c=DB.units.filter(u=>(st[u.key]||{}).mode==='confirm').length;
  const r=DB.units.filter(u=>(st[u.key]||{}).mode==='reroll').map(u=>u.key);
  document.getElementById('stat').textContent='段 '+DB.meta.counts.segs+'（装 '+DB.meta.counts.h3shots+' 镜）+ 图层 '+DB.meta.counts.post+' 镜 · 提交 '+DB.meta.totalDur+'s → 网格实长 '+DB.meta.totalReal.toFixed(2)+'s / '+DB.meta.totalFrames+' 帧 · 中文已改 '+e+' 行 · 已确认 '+c+(r.length?' · 待重抽 '+r.join('、'):'');
}
function exp(){
  const cn={},confirm={},reroll={};
  DB.units.forEach(u=>{const k=st[u.key]||{};
    if(k.cn&&Object.keys(k.cn).length)cn[u.key]=k.cn;
    if(k.mode==='confirm')confirm[u.key]=true;
    if(k.mode==='reroll')reroll[u.key]=k.note||'';});
  const obj={at:new Date().toISOString(),ep:DB.meta.ep,unit:'segment',cn_edits:cn,confirm,reroll};
  const txt=JSON.stringify(obj,null,1);
  const b=new Blob([txt],{type:'application/json'});const el=document.createElement('a');
  el.href=URL.createObjectURL(b);el.download='镜头决定_EP1.json';el.click();
  const lines=[];
  DB.units.forEach(u=>{const e=cn[u.key];if(e)for(const sec in e)for(const i in e[sec])lines.push(u.key+' ['+sec+'] 第'+(Number(i)+1)+'行 → '+e[sec][i].slice(0,50));});
  DB.units.forEach(u=>{const k=st[u.key]||{};if(k.mode==='reroll')lines.push(u.key+' 重出：'+(k.note||'(没写原因)'));else if(k.mode==='confirm')lines.push(u.key+' 确认下采样');});
  document.getElementById('out').style.display='block';
  document.getElementById('out').textContent='已下载 镜头决定_EP1.json（键=段；放回 D:\\\\comfyui\\\\数字一鸣\\\\ 或把下面这段粘给我）\\n'+(lines.join('\\n')||'（没写任何东西）');
  navigator.clipboard&&navigator.clipboard.writeText(txt).catch(()=>{});
}
function clr(){if(confirm('清空所有勾选与中文改动？（改动只存在浏览器里，清了就没了）')){st={};localStorage.removeItem(KEY);renderLib();paintStat()}}
function view(v){
  document.getElementById('lib').style.display=v==='lib'?'grid':'none';
  document.getElementById('tlwrap').classList.toggle('on',v==='tl');
  document.getElementById('bLib').classList.toggle('on',v==='lib');
  document.getElementById('bTl').classList.toggle('on',v==='tl');
  if(v==='tl')renderTl();
}
// 时间轴：块=镜（成片顺序），块上方的蓝色括号=段（=一次提交）。白色竖线=段边界（实测唯一准的），黄带=段内切点 ±1.3s 不确定带。
function renderTl(){
  const PPS=44,X0=90,TOP=74,H=104;let t=0;
  const items=DB.film.map(f=>{const it=Object.assign({},f,{x:X0+t*PPS,w:f.dur*PPS,x0:t.toFixed(1)+'s'});t+=f.dur;return it});
  const W=X0+t*PPS+40;
  let g='';
  for(let sec=0;sec<=Math.ceil(t);sec++){const x=X0+sec*PPS;g+='<line x1="'+x+'" y1="'+(TOP-12)+'" x2="'+x+'" y2="'+(TOP+H)+'" stroke="#20242a"/><text x="'+(x+3)+'" y="'+(TOP-16)+'" fill="#6f767d" font-size="10">'+sec+'s</text>';}
  const groups=[];
  items.forEach(it=>{const last=groups[groups.length-1];if(last&&last.unit===it.unit&&last.kind==='h3'&&it.kind==='h3')last.x1=it.x+it.w;else groups.push({unit:it.unit,kind:it.kind,x0:it.x,x1:it.x+it.w});});
  g+=groups.map(gr=>{if(gr.kind!=='h3')return '';const u=DB.units.find(x=>x.key===gr.unit)||{};
    return '<line x1="'+gr.x0+'" y1="46" x2="'+gr.x1+'" y2="46" stroke="#4a9eff" stroke-width="2"/>'+
      '<line x1="'+gr.x0+'" y1="46" x2="'+gr.x0+'" y2="52" stroke="#4a9eff" stroke-width="2"/>'+
      '<line x1="'+gr.x1+'" y1="46" x2="'+gr.x1+'" y2="52" stroke="#4a9eff" stroke-width="2"/>'+
      '<text x="'+(gr.x0+4)+'" y="42" fill="#8ab4f8" font-size="11">'+esc(gr.unit+(u.dur?' · 提交'+u.dur+'s / '+u.frames+'帧':''))+'</text>';}).join('');
  const blocks=items.map(it=>{
    const col=it.kind==='h3'?(it.dialogue.length?'#2f5c8c':'#26405c'):'#3b3060';
    const maxChars=Math.max(2,Math.floor(it.w/7));
    const title='镜'+it.no+' '+it.title+(it.title.length>maxChars?'…':'');
    return '<g class="node" onclick="open1(\\''+it.unit+'\\')"><title>'+esc('镜'+it.no+' '+it.title+' · '+it.dur+'s · '+(it.kind==='h3'?it.unit+' 内 Shot'+it.i:'后期图层'))+'</title>'+
      '<rect x="'+it.x+'" y="'+TOP+'" width="'+it.w+'" height="'+H+'" fill="'+col+'" stroke="#3a444d" rx="4"/>'+
      '<text x="'+(it.x+8)+'" y="'+(TOP+20)+'" fill="#e8eaed" font-size="12">'+esc(title)+'</text>'+
      '<text x="'+(it.x+8)+'" y="'+(TOP+38)+'" fill="#a9b2ba" font-size="10.5">'+it.dur+'s'+(it.kind==='h3'?' · Shot'+it.i:'')+'</text>'+
      (it.dialogue.length?'<text x="'+(it.x+8)+'" y="'+(TOP+56)+'" fill="#8ab4f8" font-size="10.5">'+it.dialogue.join(' ')+'</text>':'')+
      '<text x="'+(it.x+8)+'" y="'+(TOP+H-8)+'" fill="#7f8890" font-size="10">'+esc(it.kind==='h3'?it.unit:'图层')+'</text></g>';}).join('');
  const edges=groups.filter(gr=>gr.kind==='h3').map(gr=>'<line x1="'+gr.x0+'" y1="'+(TOP-6)+'" x2="'+gr.x0+'" y2="'+(TOP+H+2)+'" stroke="#e8eaed" stroke-width="1.5" opacity=".7"/>').join('');
  const bands=items.filter(it=>it.kind==='h3'&&it.cut_at&&it.cut_at!=='00:00.000').map(it=>'<rect x="'+(it.x-1.3*PPS)+'" y="'+(TOP+H+8)+'" width="'+(2.6*PPS)+'" height="7" fill="#f0b755" opacity=".5" rx="3"/><text x="'+(it.x-10)+'" y="'+(TOP+H+34)+'" fill="#f0b755" font-size="10">段内切</text>').join('');
  const rows=items.map(it=>{const u=DB.units.find(x=>x.key===it.unit)||{};
    return '<tr><td>镜'+it.no+'</td><td>'+esc(it.title)+'</td><td>'+esc(it.kind==='h3'?it.unit+' · Shot'+it.i:'后期图层')+'</td><td>'+it.dur+'s</td><td>'+esc(it.cut_at||'—')+'</td><td>'+esc(u.spec||'')+'</td><td>'+it.x0+'</td><td>'+(it.dialogue.length?it.dialogue.join(' '):'—')+'</td></tr>';}).join('');
  document.getElementById('tlwrap').innerHTML='<div class="tl"><svg width="'+W+'" height="'+(TOP+H+60)+'">'+g+blocks+edges+bands+
    '<text x="'+X0+'" y="26" fill="#9aa0a6" font-size="12">成片顺序（素材 '+t.toFixed(1)+'s，剪辑后目标 40.0s）· 点色块进段卡 · 横向可拖</text></svg>'+
    '<div class="tlegend"><span><i style="background:#26405c"></i>生成镜·无台词</span><span><i style="background:#2f5c8c"></i>生成镜·有台词</span><span><i style="background:#3b3060"></i>后期图层镜</span><span><i style="background:#e8eaed"></i>段边界：实测唯一准的时间点</span><span><i style="background:#f0b755;opacity:.5"></i>段内切点 ±1.3s 不确定带：一采实测段内时间码漂向"早"（段2 早 1.08s、段4 早 1.29s）⇒ 硬拍与台词尾音一律压在切点前 1.3s 以上，切点后只放静止与底噪</span></div>'+
    '<table style="margin-top:16px"><tr><th>镜</th><th>内容</th><th>属于哪一段</th><th>占时</th><th>段内切点</th><th>提交规格</th><th>素材起点</th><th>台词</th></tr>'+rows+'</table>'+
    '</div>';
}
renderChips();renderLib();paintStat();
// 自检用：node build_shot_page.mjs SEG-2 会让页面一开就展开那张段卡；写 tl 则直接进时间轴视图。平时不带参数不影响使用。
if ("${QOPEN}") { ${QOPEN === 'tl' ? "view('tl')" : `open1('${QOPEN}')`} }
</script></body></html>`;

fs.writeFileSync(OUT, html);
console.log(`✓ 镜头审阅页已写出：${OUT} · ${units.length} 张卡（生成段 ${segUnits.length} 装 ${EP.shots.filter(s => s.kind === 'h3').length} 镜 / 图层镜 ${META.counts.post}）`);
