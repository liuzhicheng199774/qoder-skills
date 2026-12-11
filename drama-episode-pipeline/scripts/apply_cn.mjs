// 把审阅页导出的中文改动落回 shots/EP1.json —— 这一步之后必须立刻跑 check.mjs，
// 因为只改中文会让英文载荷变旧，闸13 会点名到"哪个段、哪一段、中文改了英文没跟上"。
// 提交单位是段（SEG-N = 导演台的一次任务），所以这里的 key 也是段键；镜只在段里叙事。
// 用法：
//   node shots/apply_cn.mjs                      # 读 D:/comfyui/数字一鸣/镜头决定_EP1.json
//   node shots/apply_cn.mjs 路径/别的.json        # 读指定文件
//   node shots/apply_cn.mjs --dry                # 只打印将要改的行，不落盘
// 页面上的改动是"第几行"（1 起）存的，所以这里按行号精确替换；行数不匹配一律拒绝，
// 因为中英是逐行对齐的，加一行/删一行必须两边一起动，那属于结构变更，得跟我说。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const DIR = path.resolve(path.dirname(process.argv[1]));
const ROOT = path.dirname(DIR);
const ARGV = process.argv.slice(2);
const DRY = ARGV.includes('--dry');
const file = ARGV.find(a => !a.startsWith('--')) || path.join(ROOT, '镜头决定_EP1.json');

if (!fs.existsSync(file)) {
  console.log(`找不到决定文件：${file}\n先在审阅页点"导出决定"，把 镜头决定_EP1.json 放回项目根目录（或直接把 JSON 粘给我）。`);
  process.exit(1);
}
const D = JSON.parse(fs.readFileSync(file, 'utf8'));
const EP = path.join(DIR, 'EP1.json');
const J = JSON.parse(fs.readFileSync(EP, 'utf8'));
const byKey = Object.fromEntries(J.segments.map(s => [s.key, s]));   // 段是唯一的可编辑单位
const shotKeys = new Set(J.shots.map(s => s.key));

const SECTIONS = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
const changes = [];
const errors = [];

for (const [key, secs] of Object.entries(D.cn_edits || {})) {
  const seg = byKey[key];
  if (!seg) {
    if (shotKeys.has(key)) errors.push(`${key}：那是镜键。重排后六段内容挂在段上（SEG-1…SEG-5），审阅页要重新生成一次才会给段键`);
    else errors.push(`${key}：段层里没有这个键（页面数据比 EP1.json 旧？让我重建审阅页）`);
    continue;
  }
  for (const [sec, lines] of Object.entries(secs || {})) {
    if (!SECTIONS.includes(sec)) { errors.push(`${key}：未知段名 ${sec}`); continue; }
    const arr = seg.sections[sec].cn;
    for (const [idxRaw, textRaw] of Object.entries(lines)) {
      const idx = Number(idxRaw);
      const text = String(textRaw).replace(/\r/g, '');
      if (!Number.isInteger(idx) || idx < 0 || idx >= arr.length) {
        errors.push(`${key} · ${sec} · 第 ${idx + 1} 行：这一段只有 ${arr.length} 行。加行/删行会破坏中英逐行对齐，交给我手工改结构。`);
        continue;
      }
      if (arr[idx] === text) continue;
      if (!text.trim()) { errors.push(`${key} · ${sec} · 第 ${idx + 1} 行：改成空行了，六段结构不允许留空（没内容就写 N/A）`); continue; }
      changes.push({ key, sec, idx, from: arr[idx], to: text });
      if (!DRY) arr[idx] = text;
    }
  }
}

const cut = s => (s.length > 46 ? s.slice(0, 46) + '…' : s);
if (!changes.length) console.log('这次导出里没有中文改动（只有确认/重抽勾选）。');
else {
  console.log(`${DRY ? '将要' : '已落盘'} ${changes.length} 处中文改动：`);
  for (const c of changes) console.log(`  ${c.key} · ${c.sec} 第${c.idx + 1}行\n    旧：${cut(c.from)}\n    新：${cut(c.to)}`);
}
if (Object.keys(D.confirm || {}).length) console.log(`确认下采样：${Object.keys(D.confirm).join('、')}`);
if (Object.keys(D.reroll || {}).length) {
  console.log('标了重出（这些我按你说的改，改完再给你看）：');
  for (const [k, note] of Object.entries(D.reroll)) console.log(`  ${k}：${note || '(没写原因)'}`);
}
if (!DRY && (Object.keys(D.confirm || {}).length || Object.keys(D.reroll || {}).length)) {
  const LOG = path.join(DIR, 'decisions_log.json');
  const prevLog = fs.existsSync(LOG) ? JSON.parse(fs.readFileSync(LOG, 'utf8')) : [];
  prevLog.push({ at: D.at || new Date().toISOString(), file: path.basename(file), confirm: D.confirm || {}, reroll: D.reroll || {} });
  fs.writeFileSync(LOG, JSON.stringify(prevLog, null, 1));
}

if (errors.length) {
  console.log('\n✗ 有 ' + errors.length + ' 处我没法自动接：');
  errors.forEach(e => console.log('  ' + e));
  process.exit(2);
}
if (DRY) { console.log('\n（--dry：EP1.json 未改动）'); process.exit(0); }
if (changes.length) fs.writeFileSync(EP, JSON.stringify(J, null, 2) + '\n');

// 立刻跑闸：中文改了英文必然变旧，这里应当看到闸13 拦下并点名到段
console.log('\n—— 接着跑 check.mjs ——');
const r = spawnSync(process.execPath, [path.join(DIR, 'check.mjs')], { encoding: 'utf8' });
process.stdout.write(r.stdout || '');
process.stderr.write(r.stderr || '');
if (r.status !== 0) {
  console.log('\n如预期：中文改动已落盘，但英文载荷还是旧的。把上面点名的那几行英文我重写一版给你，你只审中文。');
}
process.exit(r.status === 0 ? 0 : 1);
