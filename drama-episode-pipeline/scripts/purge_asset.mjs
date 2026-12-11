// 判废图删盘器（fail-closed）：node shots/purge_asset.mjs --key=S08 --idx=11 [--apply]
// 三道预检全过才删：① 活作业（KS /api/queue 里该 pid 还在 pending/running 就拒）
// ② 引用面（段表/定妆决定/工作流/其他资产/脚本里出现该文件名就拒）③ 字节对账（盘上大小==manifest 记账值）
// 删的三样：assets/ep<EP>/<KEY>/<idx>.png + 同名缩略图 + manifest 条目（原子写 .part→rename）
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KS = process.env.KS_API || 'http://<YOUR-KS-HOST>:<PORT>';
const arg = (n, d = '') => { const a = process.argv.find(x => x === `--${n}` || x.startsWith(`--${n}=`)); return a ? (a.includes('=') ? a.split('=').slice(1).join('=') : '') : d; };
const EP = Number(arg('ep', 3)); const KEY = arg('key'); const IDX = Number(arg('idx')); const APPLY = process.argv.includes('--apply');
if (!/^[A-Z]\d{2}[A-Z]?$/.test(KEY) || !Number.isInteger(IDX) || IDX < 1) {
  console.error('用法: node shots/purge_asset.mjs --ep=3 --key=S08 --idx=11 [--apply]'); process.exit(2);
}
const manPath = path.join(ROOT, `assets/ep${EP}_manifest.json`);
const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
const slot = (man.assets || man)[KEY];
if (!slot) { console.error(`✗ manifest 里没有 ${KEY}`); process.exit(3); }
const entry = slot.images.find(x => Number(x.idx) === IDX);
if (!entry) { console.error(`✗ ${KEY} 没有 #${IDX}（现有 idx=${slot.images.map(x => x.idx).join(',')}）`); process.exit(3); }

const rel = entry.file || `assets/ep${EP}/${KEY}/${IDX}.png`;
const local = path.join(ROOT, rel);
const thumb = path.join(ROOT, 'assets/thumbs', path.relative('assets', local).replace(/\.png$/, '.jpg'));
const fails = [];

// ③ 字节对账
const st = fs.existsSync(local) ? fs.statSync(local) : null;
if (!st) fails.push(`盘上找不到 ${rel}`);
else if (entry.bytes && st.size !== entry.bytes) fails.push(`字节对账不过：盘上 ${st.size} != manifest ${entry.bytes}`);

// ① 活作业
if (entry.pid) {
  try {
    const q = await (await fetch(`${KS}/api/queue`, { signal: AbortSignal.timeout(15000) })).json();
    const live = [...(q.queue_running || []), ...(q.queue_pending || [])]
      .filter(item => (item[1] || '') === entry.pid);
    if (live.length) fails.push(`KS 队列里该作业还活着（pid ${String(entry.pid).slice(0, 8)}）`);
  } catch (e) { fails.push(`读不到 KS 队列（${e.message}）——判不了活作业，先不删`); }
}
if (fs.existsSync(local + '.part')) fails.push(`${rel}.part 还在（有写入正在进行）`);
if (st && (Date.now() - st.mtimeMs) < 120000) fails.push(`${rel} 两分钟内被写过`);

// ② 引用面：除 manifest 自身外，全项目凡出现该资产路径即拒（裸文件名会跨资产误报，故只认带 KEY 的写法）
const base = path.basename(rel);
const needles = [rel.replace(/\\/g, '/'), `assets/ep${EP}/${KEY}/${base}`, `${KEY}/${base}`];
const scanDirs = [path.join(ROOT, 'shots'), path.join(ROOT, 'assets')];
const scanFiles = [path.join(ROOT, '定妆决定.json')];
for (const f of fs.readdirSync(ROOT)) if (/\.mjs$/.test(f)) scanFiles.push(path.join(ROOT, f));
const hits = [];
const walk = d => {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) { if (f.name !== 'thumbs') walk(p); continue; }
    if (!/\.(json|mjs|py|ps1|sh|md|ass|txt)$/.test(f.name)) continue;
    if (p === manPath) continue;
    let t; try { t = fs.readFileSync(p, 'utf8'); } catch { continue; }
    for (const n of needles) {
      if (t.includes(n)) { hits.push(`${path.relative(ROOT, p)} ← "${n}"`); break; }
    }
  }
};
for (const d of scanDirs) if (fs.existsSync(d)) walk(d);
for (const f of scanFiles) { if (!fs.existsSync(f)) continue; const t = fs.readFileSync(f, 'utf8'); for (const n of needles) { if (t.includes(n)) { hits.push(`${path.relative(ROOT, f)} ← "${n}"`); break; } } }
if (hits.length) fails.push('引用面非空：\n     ' + hits.join('\n     '));

const dec = JSON.parse(fs.readFileSync(path.join(ROOT, '定妆决定.json'), 'utf8'));
if (Number(dec?.confirm?.[KEY]) === IDX) fails.push(`#${IDX} 正是 confirm.${KEY} 的定妆图，不许删`);

console.log(`预检 ${KEY} #${IDX}（round=${entry.round ?? '?'} seed=${entry.seed ?? '?'} remote=${entry.remote ?? '?'}）`);
if (entry.input_name) console.log(`  · KS input 里还有一份副本：${entry.input_name}（本脚本不动远端，需要时你手动清）`);
if (fails.length) { console.error('✗ 拒删：\n  - ' + fails.join('\n  - ')); process.exit(1); }
console.log(`  ✓ 三道预检全过（无活作业 · 引用面为空 · 字节对账 ${st.size}B）`);
if (!APPLY) { console.log('干跑模式：加 --apply 才真删。'); process.exit(0); }

let freed = st.size;
fs.unlinkSync(local);
let thumbGone = false;
if (fs.existsSync(thumb)) { freed += fs.statSync(thumb).size; fs.unlinkSync(thumb); thumbGone = true; }
slot.images = slot.images.filter(x => Number(x.idx) !== IDX);
const tmp = manPath + '.part';
fs.writeFileSync(tmp, JSON.stringify(man, null, 2) + '\n');
fs.renameSync(tmp, manPath);
console.log(`✓ 已删 ${rel}${thumbGone ? ' + 缩略图' : ''}，manifest 条目移除（剩 ${slot.images.length} 条），释放 ${(freed / 1048576).toFixed(1)} MB`);
