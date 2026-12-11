// UI-R5 拉片器：把 KS 上「在版」的逐段导出 mp4 拉到本机 preview/，并在 KS 侧抽首/中/末三帧缩略。
// 为什么在 KS 抽帧：本机没有 ffmpeg（项目环境账），缩略图只能远端生成再 scp 回来。
// 两种寻址（二选一）：
//   A) 按在版清单（10-27 加，给页面铺片走这条）：
//      node shots/pull_verdict_media.mjs --plan=preview/ep2/inventory.json [--only=SEG-5,SEG-6]
//      条目 = {key, stage:first|refine, dir:<minimax_seg_export/时间串>, file:<seg_0002_pre.mp4>, run_tag, note}
//      为什么要清单：runs.json 里大量早期条目 pid='-'，而且"当前在版"本来就是跨多次提交拼出来的
//      （场A 二采在 223506、场B 二采在 001653、SEG-5 一采在 011148…）——只按 pid 认会把废版拉回页面。
//      清单的 dir/file 从 EP2_全片_1.0MP_交付_v1.md 的「落盘母本」列抄，那一列是定版事实源。
//   B) 按某一跑的 pid（原用法，新跑验收走这条）：
//      --ep=2 --stage=first --pid=<prompt_id> [--dir=<时间串>] —— 段序取 runs.json 那条的 segs 下标。
// 落盘：preview/ep<N>/<first|refine>/<SEG键>.mp4 + <SEG键>.f0/f1/f2.jpg
// 台账：preview/ep<N>/manifest.json（页面据此决定段卡上有没有片可看、能不能点通过）
// 幂等：同段同 stage 重跑=覆盖（先写 .part 校验字节再原子 mv）；对不上直接报错退出。
// 远端动作（stat/ffprobe/三帧）合进 shots/pull_seg_media.sh 一次 ssh —— 逐条 ssh 拼 awk 会被 Git Bash 打散。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
// 必须走 ~/.ssh/config 里的别名：KS 的 SSH 口不是 22（=40108），写 root@IP 会连到超时
const KS = 'KS';
const EXPORT = '/data/ComfyUI-0.38/output/minimax_seg_export';
const REMOTE_HELPER = '/data/build/pull_seg_media.sh';
const API = process.env.KS_API || 'http://<YOUR-KS-HOST>:<PORT>';
const A = k => (process.argv.find(x => x.startsWith('--' + k + '=')) || '').split('=')[1] || '';
const ONLY = A('only') ? A('only').split(',').map(s => s.trim()) : null;
// stage 的规范名=first_pass/refine（与 workbench_server 的校验、页面的 STAGES、build_director 的二采硬闸同一套）。
// 拉片器允许写简名 first，但一律归一后落盘/落台账——10-27 实测：简名 "first" 直接进 manifest 会让页面
// 找不到这一档（它按 first_pass 取），结果段卡上只剩二采播放器、一采全显示"没片"。
const normStage = s => (s === 'first' ? 'first_pass' : s);
const sh = (bin, args) => execFileSync(bin, args, { encoding: 'utf8', maxBuffer: 64 << 20 });
const ssh = cmd => sh('ssh', ['-o', 'ConnectTimeout=25', KS, cmd]);
const runs = JSON.parse(fs.readFileSync(path.join(ROOT, 'shots/runs.json'), 'utf8'));

let EP; const jobs = [];
const PLAN = A('plan');
if (PLAN) {
  const inv = JSON.parse(fs.readFileSync(path.join(ROOT, PLAN), 'utf8'));
  if (!Number.isInteger(inv.ep)) throw new Error(`${PLAN} 缺 ep 字段`);
  EP = inv.ep;
  for (const x of inv.items || []) {
    const st = normStage(x.stage);
    if (!['first_pass', 'refine'].includes(st)) throw new Error(`清单里 ${x.key} 的 stage=${x.stage} 非法（只认 first/first_pass/refine）`);
    if (!x.dir || !x.file) throw new Error(`清单里 ${x.key}/${x.stage} 缺 dir 或 file`);
    jobs.push({ key: x.key, stage: st, remote: `${EXPORT}/${x.dir}/${x.file}`,
      run_tag: x.run_tag || `dir ${x.dir}`, pid: x.pid || null, note: x.note || '', dir: x.dir, file: x.file });
  }
  if (!jobs.length) throw new Error(`${PLAN} 的 items 是空的`);
} else {
  EP = Number(A('ep'));
  const STAGE = normStage(A('stage')), PID = A('pid');
  if (![1, 2].includes(EP) || !['first_pass', 'refine'].includes(STAGE) || !PID) {
    console.error('用法: --plan=<在版清单.json>  或  --ep=<1|2> --stage=<first|refine> --pid=<prompt_id> [--dir=<时间串>] [--only=SEG-x,...]');
    process.exit(2);
  }
  const entry = runs.find(r => r.pid === PID || r.pid_prev_shot === PID);
  if (!entry) throw new Error(`runs.json 里没有 pid ${PID}（先回填台账再拉片）`);
  const keys = (entry.segs || []).map(s => s.key);
  if (!keys.length) throw new Error(`台账第 ${entry.run_tag} 条没有 segs 数组，段序无从对`);
  // 导出目录：--dir 优先 → 历史 API → 时间就近（服务重启会把这一跑的 history 冲没，
  // 10-27 实测：重启后查 rr9 的 pid 返回 {}，但 minimax_seg_export/ 目录还在，按台账时间能认回来）
  let expDir = A('dir'), how = '--dir';
  if (!expDir) {
    try {
      const h = await (await fetch(`${API}/api/history/${PID}`, { signal: AbortSignal.timeout(60000) })).json();
      const m = JSON.stringify(h).match(/minimax_seg_export\/([0-9_]{13,17})/);
      if (m) { expDir = m[1]; how = 'history'; }
    } catch (e) { /* 走时间就近 */ }
  }
  if (!expDir) {
    const at = new Date(entry.pid_at || entry.at);
    if (isNaN(at)) throw new Error('台账这条没有 pid_at/at，时间就近也认不了——请传 --dir=<时间串>');
    const all = ssh(`ls -1 ${EXPORT} 2>/dev/null | tr "\\n" " "`).trim().split(/\s+/).filter(x => /^[0-9_]{13,17}$/.test(x));
    const t = n => Date.UTC(+n.slice(0, 4), +n.slice(4, 6) - 1, +n.slice(6, 8), +n.slice(9, 11), +n.slice(11, 13), +(n.slice(13, 15) || 0));
    const cand = all.map(n => ({ n, d: t(n) - at.getTime() })).filter(x => x.d > -120e3).sort((a, b) => Math.abs(a.d) - Math.abs(b.d));
    if (!cand.length) throw new Error(`历史查不到、minimax_seg_export 里也没有 >= ${at.toISOString()} 的目录（请传 --dir=<时间串>）`);
    expDir = cand[0].n; how = `时间就近（容器钟=UTC，偏差 ${(cand[0].d / 1000).toFixed(0)}s；history 没这条=服务重启冲掉了）`;
  }
  jobs.push(...keys.map((k, i) => {
    const f = `seg_${String(i).padStart(4, '0')}.mp4`;
    return { key: k, stage: STAGE, remote: `${EXPORT}/${expDir}/${f}`, run_tag: entry.run_tag,
      pid: entry.pid, note: `目录 ${expDir}（${how}）·段#${i}`, dir: expDir, file: f };
  }));
}

const picked = jobs.filter(x => !ONLY || ONLY.includes(x.key));
if (!picked.length) throw new Error('--only 点名后没剩任何段');
const LOCAL_ROOT = path.join(ROOT, `preview/ep${EP}`);
for (const st of new Set(picked.map(x => x.stage))) fs.mkdirSync(path.join(LOCAL_ROOT, st), { recursive: true });
const MANIFEST = path.join(LOCAL_ROOT, 'manifest.json');
const man = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : { ep: EP, segs: {} };

const lines = []; const done = [];
for (const j of picked) {
  const LOCAL = path.join(LOCAL_ROOT, j.stage);
  const dir = path.dirname(j.remote);
  const out = ssh(`bash ${REMOTE_HELPER} ${j.remote}`);
  if (out.trim() === 'MISSING') {
    lines.push(`  ${j.key}/${j.stage} ✗ 远端没有 ${j.dir}/${j.file}，跳过`);
    continue;
  }
  const remoteBytes = Number((out.match(/^BYTES (\d+)/m) || [])[1] || 0);
  // 时长用 ffprobe（ffmpeg -v error 会把进度里的 time= 一起压掉，量不出=0，三张缩略全挤到首帧）
  const total = Number((out.match(/^DUR ([\d.]+)/m) || [])[1] || 0);
  const thumbs = [...out.matchAll(/^T (.+)$/gm)].map(m => m[1].trim());
  if (!remoteBytes) throw new Error(`${j.key}/${j.stage} 远端字节读数失败：${out}`);
  if (!total) lines.push(`  ${j.key}/${j.stage} · 时长读数失败（缩略图可能只出首帧）`);
  if (thumbs.length !== 3) throw new Error(`${j.key}/${j.stage} 远端只给出 ${thumbs.length} 张缩略，够不着三帧判定`);
  const tmpLocal = `${LOCAL}/.${j.key}.mp4.part`;
  sh('scp', ['-o', 'ConnectTimeout=25', '-q', `${KS}:${j.remote}`, tmpLocal]);
  const got = fs.statSync(tmpLocal).size;
  if (got !== remoteBytes) { fs.rmSync(tmpLocal, { force: true }); throw new Error(`${j.key}/${j.stage} mp4 字节对不上：本机 ${got} ≠ 远端 ${remoteBytes}`); }
  const finalPath = `${LOCAL}/${j.key}.mp4`;
  // 覆盖要先删目标：Windows 上残留读句柄（浏览器放过这个文件的 workbench_server）会拒 rename，
  // 报错点名归因，别让它退化成"拉片器坏了"。
  try { if (fs.existsSync(finalPath)) fs.rmSync(finalPath); }
  catch (e) { throw new Error(`${j.key}/${j.stage} 旧片删不掉（多半是 workbench_server 残留读句柄，重启服务再试）：${e.message}`); }
  fs.renameSync(tmpLocal, finalPath);
  // 多源 scp 到目录后，本机拿到的是远端原名（_thumb_seg_0001_0.jpg 这种），必须逐张改成段键名 ——
  // 10-27 实测：想靠 scp 一条命令改名落盘是不行的，只有单源 scp 才认目标文件名。
  sh('scp', ['-o', 'ConnectTimeout=25', '-q', ...thumbs.map(r => `${KS}:${r}`), LOCAL + '/']);
  for (let i = 0; i < 3; i++) {
    const raw = `${LOCAL}/${path.basename(thumbs[i])}`;
    if (fs.existsSync(raw)) fs.renameSync(raw, `${LOCAL}/${j.key}.f${i}.jpg`);
  }
  for (let i = 0; i < 3; i++) {
    const p = `${LOCAL}/${j.key}.f${i}.jpg`;
    if (!fs.existsSync(p) || !fs.statSync(p).size) throw new Error(`${j.key}/${j.stage} 缩略 #${i} 没落盘（${p}）`);
  }
  ssh(`rm -f ${dir}/_thumb_${path.basename(j.file, '.mp4')}_*.jpg`);
  man.segs[j.key] = { ...(man.segs[j.key] || {}), [j.stage]: {
    file: `preview/ep${EP}/${j.stage}/${j.key}.mp4`,
    thumbs: [0, 1, 2].map(i => `preview/ep${EP}/${j.stage}/${j.key}.f${i}.jpg`),
    run_tag: j.run_tag, pid: j.pid, export_dir: j.dir, seg_file: j.file,
    bytes: got, seconds: +total.toFixed(3), pulled_at: new Date().toISOString(), note: j.note,
  } };
  lines.push(`  ${j.key}/${j.stage} ✓ ${(got / 1e6).toFixed(2)}MB · ${total.toFixed(2)}s · ${j.run_tag}`);
  done.push(`${LOCAL}/${j.key}.mp4`);
}
const tmp = MANIFEST + '.part';
// 清掉归一前的简名键，免得台账里同一档留两份（first 与 first_pass 并存会让页面计数翻倍）
for (const v of Object.values(man.segs)) if (v.first) delete v.first;
fs.writeFileSync(tmp, JSON.stringify(man, null, 1));
fs.renameSync(tmp, MANIFEST);
console.log(`拉片 ep${EP} · 本批点名 ${picked.length} 条${PLAN ? `（清单 ${PLAN}）` : ''}`);
lines.forEach(l => console.log(l));
const nSeg = Object.keys(man.segs).length;
const nBoth = Object.values(man.segs).filter(v => v.first_pass && v.refine).length;
console.log(`台账 ${path.relative(ROOT, MANIFEST)}：${nSeg} 段有片，其中一采+二采齐 ${nBoth} 段`);
if (done.length) console.log('  md5(本机) ' + crypto.createHash('md5').update(fs.readFileSync(done[0])).digest('hex').slice(0, 16) + `（${path.relative(ROOT, done[0])}，抽查用）`);
else console.log('  ✗ 一段都没拉回来，检查 --plan/--dir/pid');
