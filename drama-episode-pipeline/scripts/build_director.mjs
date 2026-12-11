// 把 shots/payload/<段>.en.txt + <段>.submit.json 装配成一份可直接拖进 ComfyUI 的导演台工作流。
// 基准 = D:/comfyui/_base_yicai.json（他自己那份跑通过的一采图），只改导演台节点 12 的载荷与采样档，
// 接线一律照基准，不自己造（links/节点 id 都不动）。
// 两条写死的坑（10-18 实测，见项目记忆）：
//   1) 每个节点除位置数组 widgets_values 还带 widgets_values_named，插件恢复优先读 named ⇒ 两处一起写；
//   2) durationSec 一位小数、帧数由它反推 ⇒ 这里给整数时长并核 17k+5 网格，写不进就报错而不是硬塞。
// 用法：
//   node shots/build_director.mjs                # 出 8 步 Turbo @768p 那一档（验内容用）
//   node shots/build_director.mjs --tier=25      # 出 25 步不加速那一档（正式首采）
//   node shots/build_director.mjs --verify       # 只把已生成的 JSON 读回来对账，不重写
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SELF = process.argv[1];
const DIR = path.resolve(path.dirname(SELF));            // shots/
const ROOT = path.dirname(DIR);                          // 数字一鸣/
const COMFY = path.dirname(ROOT);                        // D:\comfyui
const ARGV = process.argv.slice(2);
const TIER = (ARGV.find(a => a.startsWith('--tier=')) || '--tier=8').slice(7);
const VERIFY = ARGV.includes('--verify');
// --segs=SEG-1,SEG-2 只装这几段（来回调试时用，别整片重跑）；--cont=22 开段间承接并给重叠帧数。
const SEGS_ARG = (ARGV.find(a => a.startsWith('--segs=')) || '').slice(7).split(',').filter(Boolean);
const CONT = Number((ARGV.find(a => a.startsWith('--cont=')) || '--cont=0').slice(7));
// --nocont=SEG-3 把"换场"的那几段从承接里摘出去。承接（Motion Context）只该用在同一场戏的段之间：
// 10-23 r8 实测，SEG-3 从卧室硬切到办公室，一 pin 上一段片尾，模型就把卧室那张脸再演 4.6 秒，
// 12 秒的段只剩 7.9 秒给正片。摘掉承接的段自己起幅，帧数也不再 +12。
const NOCONT = (ARGV.find(a => a.startsWith('--nocont=')) || '').slice(9).split(',').filter(Boolean);
// --chain=N 承接链深度（10-25 用户点头从 Dramake 搬入的"链深熔断"）：从母版重开=0，续写一手 +1。
// 熔断线：开着承接且 chain>=3 ⇒ 直接拒交——必须回到验收通过的那条母版重开链（--chain=0）。
// 理由：每手漂移只多一点，但沿上一段片尾逐手累积成身份/服装/材质漂移（EP1 SEG-2B 承接尾巴案实测）。
// 跨场、或画面已见漂移时不管计数都要回母版——那半归人眼，这里只保证计数不失控。
const CHAIN_RAW = (ARGV.find(a => a.startsWith('--chain=')) || '').slice(8);
const CHAIN = CHAIN_RAW === '' ? 0 : Number(CHAIN_RAW);
if (!Number.isInteger(CHAIN) || CHAIN < 0) throw new Error(`--chain 要非负整数（母版重开=0，续写一手 +1），收到 "${CHAIN_RAW}"`);
// --export=segments 分段导出（10-25 用户硬规矩：多段生成必须一段一 mp4，落盘即出片、崩了不白烧）。
// 插件账（plan.py:670 _resolve_export_mode）：output.exportMode 认 all|segments，segments=每段跑成功立刻
// flush seg_XXXX.mp4（executor_core.py:1604 crash-safe）；默认仍 all（EP1 存量载荷不动），EP2 起一律带 --export=segments。
const EXPORT_MODE = (ARGV.find(a => a.startsWith('--export=')) || '--export=all').slice(9);
if (!['all', 'segments'].includes(EXPORT_MODE)) throw new Error(`--export 只认 all / segments，收到 "${EXPORT_MODE}"`);
// --rev=N 给同一档同一批段再起一个缓存/文件名后缀。段缓存按 cache_name 命中，
// 改完提示词若还用老 cache_name 会直接吃上一跑的缓存 ⇒ 每一跑都要换 rev。
const REV = (ARGV.find(a => a.startsWith('--rev=')) || '').slice(6);
// --cache=NAME 钉住段缓存目录名。二采必须指到那份我验过的一采缓存上（插件按"一采指纹"=
// 同一份 timeline + 同一 seed + 同一档采样参数去认缓存；对不上它只会重写一采并拒绝二采），
// 而二采自己的输出文件名另算，所以 cache_name 与 RUN_TAG 在这里必须能分开。
const CACHE_ARG = (ARGV.find(a => a.startsWith('--cache=')) || '').slice(8);
// --refsage=off 只摘"二采链"上的 sage 两颗节点（30 KJ / 31 内存高效补丁），让 32 直连 38 与 33；
// 一采侧 n14 的 sage 不动。⚠ 10-23 上午 B 案实测：sage 在时崩 Segment 2（index 1）、摘掉后崩 Segment 1
// （index 0，既没承接也没 Guide 帧）⇒ "崩因=承接"和"崩因=sage"两条都作废，真相对这台机上"第一次真正尝试
// refine 的那一段必崩"。这一档留着当"已排除的变量"，不是修法。
const REF_SAGE = (ARGV.find(a => a.startsWith('--refsage=')) || '--refsage=on').slice(10);
if (REF_SAGE !== 'on' && REF_SAGE !== 'off') throw new Error(`--refsage 只认 on / off，收到 ${REF_SAGE}`);
// runs.json 台账（用户 10-24 口径：任何一条出的视频都要能反查当时的 seed）：
// 构建即落一行；交完作业用 --record-pid=<pid> [--file=<工作流文件名>] 回填 prompt_id。
const RUNS = path.join(DIR, 'runs.json');
const REC_PID = (ARGV.find(a => a.startsWith('--record-pid=')) || '').slice(13);
if (REC_PID) {
  const wantFile = (ARGV.find(a => a.startsWith('--file=')) || '').slice(7);
  if (!fs.existsSync(RUNS)) throw new Error('没有 shots/runs.json 台账，先构建一跑');
  const L = JSON.parse(fs.readFileSync(RUNS, 'utf8'));
  const e = wantFile ? [...L].reverse().find(x => x.file === wantFile) : L[L.length - 1];
  if (!e) throw new Error(`台账里找不到 ${wantFile || '最近一条'}`);
  e.pid = REC_PID; e.pid_at = new Date().toISOString();
  fs.writeFileSync(RUNS, JSON.stringify(L, null, 1));
  console.log(`✓ 台账回填：${e.file} ← pid ${REC_PID}（seed ${e.seed}）`);
  process.exit(0);
}
// —— 台账回填：验片结论与"入片区间"（Dramake 借鉴② accepted_ranges，10-25 落地准备工作）——
// --qc=待验|passed|failed|弃用  验片状态；--accept=2.1-6.8,9-11.5  本跑里真正可用的秒区间（可多段，逗号分隔）。
// 三账分记的口径：runs.json 的 segs[].dur 是"生成了多长"，accepted_ranges 是"哪几秒可用"，
// 入片多长由剪辑层定——"验片技术通过"与"值得入片"从此不是一个状态。
// 用法：node shots/build_director.mjs --qc=passed --accept=1.2-4.8 [--file=<工作流文件名>]（缺 --file 回填最近一条）
const QC_SET = (ARGV.find(a => a.startsWith('--qc=')) || '').slice(5);
const ACCEPT_SET = (ARGV.find(a => a.startsWith('--accept=')) || '').slice(9);
if (QC_SET || ACCEPT_SET) {
  const wantFile = (ARGV.find(a => a.startsWith('--file=')) || '').slice(7);
  if (!fs.existsSync(RUNS)) throw new Error('没有 shots/runs.json 台账，先构建一跑');
  const L = JSON.parse(fs.readFileSync(RUNS, 'utf8'));
  const e = wantFile ? [...L].reverse().find(x => x.file === wantFile) : L[L.length - 1];
  if (!e) throw new Error(`台账里找不到 ${wantFile || '最近一条'}`);
  if (QC_SET && !['待验', 'passed', 'failed', '弃用'].includes(QC_SET)) throw new Error(`--qc 只认 待验/passed/failed/弃用，收到 "${QC_SET}"`);
  if (ACCEPT_SET) {
    // fail-closed：区间语法与"落在本跑总时长内"两关都过才收（区间单位=秒，相对该条 run 的 0 点）
    // 10-27 订正：segs[].dur 是一位小数取整值（场A 四段取整合计 36.00s），真实长度按 total_frames/fps 算
    // （886/24=36.92s）。只取取整秒会把"整段入片 0-36.92"这种合法区间判超界，故两账取大者当尺子。
    const totalSec = Math.max(e.segs.reduce((a, s) => a + s.dur, 0), (e.total_frames || 0) / (e.fps || 24));
    for (const tok of ACCEPT_SET.split(',').map(t => t.trim()).filter(Boolean)) {
      const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(tok);
      if (!m) throw new Error(`--accept 里「${tok}」不是 <起>-<止> 秒区间（例 2.1-6.8,9-11.5）`);
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (b <= a) throw new Error(`--accept 里「${tok}」止≤起或为空窗`);
      if (b > totalSec + 0.001) throw new Error(`--accept 里「${tok}」超出本跑总时长 ${totalSec.toFixed(2)}s：这段根本没生成到那儿`);
    }
  }
  if (QC_SET) e.qc_status = QC_SET;
  if (ACCEPT_SET) e.accepted_ranges = ACCEPT_SET;
  e.qc_at = new Date().toISOString();
  if (e.qc_status === 'passed' && !e.accepted_ranges) console.log('（提醒：qc=passed 但没给 --accept——"技术通过"≠"整段入片"。要么回填 --accept=0-<全长> 表明确实整段用，要么留着下回剪点定账。）');
  fs.writeFileSync(RUNS, JSON.stringify(L, null, 1));
  console.log(`✓ 台账回填：${e.file} ← qc ${e.qc_status || '—'} · accepted_ranges ${e.accepted_ranges || '—'}`);
  process.exit(0);
}
// —— 二采的三个单变量探针（都只动 refine 侧，不进一采指纹 ⇒ 段缓存 HIT 不受影响，每次 2–3 分钟出结论）——
//   --refmp=0.7      二采画幅（1.5MP 是社区档；崩点若在"尺寸/patchify"这一维，降档就能跑出成片）
//   --refunet=NAME    第二遍 UNET（w4a8 mixed 是社区档；盘上还有 int8_convrot 21GB / bf16 40.2GB）
//   --refsampler=X    二采 sampler（官方示例写 euler，我这里一直用 res_multistep）
const REF_MP = (ARGV.find(a => a.startsWith('--refmp=')) || '').slice(8);
const REF_UNET = (ARGV.find(a => a.startsWith('--refunet=')) || '').slice(10);
const REF_SAMPLER = (ARGV.find(a => a.startsWith('--refsampler=')) || '').slice(13);
// 二采模式探针：refine=只重采样不放大 / upscale=官方路线 / latent_upscale=只放大不重采样
const REF_MODE = (ARGV.find(a => a.startsWith('--refmode=')) || '').slice(10);
// —— 参考图喂给模型的尺寸（10-24 用户口径：H3 吃参考图细节，图一律 16:9·4K）——
// 插件源码账（plan.py:86-115 + conditioning.py:25）：段级 refImageSize 认 match|1024|1280|1536|max；
// match=官方把参考图缩到视频画布(1152×640)再进编码器，4K 源在这一档等于白给；
// max=官方节点按原生比例吃到模型编码上限，1024/1280/1536=导演台侧长边封顶。
// 默认仍 match（与 rr1–rr6 全部已验载荷一致）；rr7 起用 --refsize=max 做单变量探针。
const REF_SIZE_RAW = (ARGV.find(a => a.startsWith('--refsize=')) || '').slice(10);
const REF_SIZE = REF_SIZE_RAW || 'match';
if (!['match', '1024', '1280', '1536', 'max'].includes(REF_SIZE)) throw new Error(`--refsize 只认 match/1024/1280/1536/max，收到 ${REF_SIZE_RAW}`);

const BASE_PATH = path.join(COMFY, '_base_yicai.json');
const PAY = path.join(DIR, 'payload');
const SUB = JSON.parse(fs.readFileSync(path.join(DIR, 'EP1.json'), 'utf8'));
// 导演台"公共参数"（10-24 从插件源码核实）：timeline.global.commonEnabled=true 时，
// 每段提交的提示词 = global.prompt + "\n\n" + 段提示词（concat_common_segment_prompt）。
// 只搬文本：参考图/音频留在段级，全片挂上去会让每段都见到全部角色 ⇒ 长幽灵人。
const COMMON = String((SUB.global && SUB.global.commonPrompt && SUB.global.commonPrompt.en) || '');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'ep1_manifest.json'), 'utf8'));

// 本地文件 → KS input 里那个名字（导演台只认 input 目录里的文件名）
const REMOTE = {};
for (const a of Object.values(MANIFEST.assets)) for (const im of a.images || []) if (im.file && im.remote) REMOTE[im.file] = im.remote;

const FPS = 24;
// 10-23 用户从社区拿到的验证路线，替换掉我原来"25 步 0.5MP 正式档"的打算：
//   一采 = Turbo 8 步 LoRA @0.7MP（导演台官方 16:9 表里 0.7 → 1152×640），二采 = w4a8 二采模型 + 4 步 Turbo LoRA
//        + BasicScheduler(beta,3,denoise0.2) + h3_latent 三级放大到 1.5MP（16:9 → 1696×928），一次 Queue 出成片。
//   成本账：一采 8/25 步 × 1.4 像素 ≈ 0.45×，二采 3 步 @1.5MP ≈ 0.36× ⇒ 两采合计比 25 步 0.5MP 便宜，
//   而终片像素是它的 3 倍。所以 '25'/'8p4' 这两档从现在起只是历史档，别再往上报。
const TIERS = {
  '8': { name: '8步Turbo·768p·验内容', steps: 8, shift_video: 6, shift_audio: 3, width: 1344, height: 768, ref_max: 1344,
         megapixels: +((1344 * 768) / 1e6).toFixed(2),
         lora: 'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors', suffix: 'H3一采_EP1_{SEG}_8步768p.json' },
  '25': { name: '25步不加速·0.5MP·历史档（已被两采路线替掉）', steps: 25, shift_video: 12, shift_audio: 3, width: 960, height: 544, ref_max: 960,
          megapixels: 0.5, lora: null, suffix: 'H3一采_EP1_{SEG}_25步0.5MP.json' },
  // 8 步 Turbo 挂 768p 那份 LoRA、画布降到 0.4MP：来回调试内容用，成本约为 768p 档的三分之一。
  // 16:9 @0.4MP 按导演台自己的 resolution_from_selector（mp*1024*1024 再吸到 32 的倍数）= 864×480。
  '8p4': { name: '8步Turbo·0.4MP·来回调试内容', steps: 8, shift_video: 6, shift_audio: 3, width: 864, height: 480, ref_max: 864,
           megapixels: +((864 * 480) / 1e6).toFixed(2),
           lora: 'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors', suffix: 'H3一采_EP1_{SEG}_8步0.4MP.json' },
  // —— 现在的主路线：一采 0.7MP / 8 步 ——
  '8p7': { name: '一采 8步Turbo·0.7MP', steps: 8, shift_video: 6, shift_audio: 3, width: 1152, height: 640, ref_max: 1152,
           megapixels: 0.7, lora: 'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors',
           suffix: 'H3一采_EP1_{SEG}_8步0.7MP.json' },
  // —— 二采：一采侧参数必须与那份验过的一采逐字一致（插件靠它算"一采指纹"），差别全在 refine 链上 ——
  'r2':  { name: '二采 w4a8·3步·1.5MP', steps: 8, shift_video: 6, shift_audio: 3, width: 1152, height: 640, ref_max: 1152,
           megapixels: 0.7, lora: 'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors',
           suffix: 'H3二采_EP1_{SEG}_w4a8_3步1.5MP.json',
           refine: { unet: 'minimax_h3_ref2va_pruned_w4a8_mixed.safetensors',
                     lora: 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors',
                     scheduler: 'beta', steps: 3, denoise: 0.2,
                     mode: 'upscale', upscale_method: 'h3_latent',
                     latent_upscale_model: 'minimax_h3_latent_upscaler_3d_bf16.safetensors',
                     sampler: 'res_multistep', passes: 1, seed_mode: 'inherit',
                     aspect_ratio: '跟随导演台', megapixels: 1.5,
                     skip_fl2v: true, confirm_first_pass: true,
                     enable_latent_chunking: false, enable_tiling: false } },
};
const T = TIERS[TIER];
if (!T) throw new Error(`没有 --tier=${TIER} 这一档，可选 ${Object.keys(TIERS).join(' / ')}`);
const REF_OVERRIDES = [['--refmp', REF_MP], ['--refunet', REF_UNET], ['--refsampler', REF_SAMPLER], ['--refmode', REF_MODE]].filter(([, v]) => v);
if (REF_OVERRIDES.length && !T.refine) throw new Error(`${REF_OVERRIDES.map(x => x[0]).join(' / ')} 只对带 refine 的档（r2）有意义，当前档 ${TIER} 没有二采链`);
if (T.refine) {
  // 就地改这一档的二采旋钮（TIERS 是进程内的常量，改它不碰基准图也不碰一采指纹）
  if (REF_MP) T.refine.megapixels = Number(REF_MP);
  if (REF_UNET) T.refine.unet = REF_UNET;
  if (REF_SAMPLER) T.refine.sampler = REF_SAMPLER;
  // 插件认的三档：refine（同画布重采样）/ upscale（放大+重采样）/ latent_upscale（只放大）
  if (REF_MODE) T.refine.mode = ['refine', 'upscale', 'latent_upscale'].includes(REF_MODE) ? REF_MODE : (() => { throw new Error(`--refmode 只能是 refine / upscale / latent_upscale，给了 ${REF_MODE}`); })();
  console.log(`（二采探针覆盖：${REF_OVERRIDES.map(([k, v]) => `${k}=${v}`).join(' · ')}；没点的仍按档上的默认 1.5MP / w4a8 mixed / res_multistep）`);
}

// seed：用户 10-24 定口径——视频生成不许固定 seed，默认每次构建随机一个（同载荷同 seed=逐字节同一片，
// 固定着就等于重掷白烧 GPU）。要复现某个好 take 或钉回开场那一跑时用 --seed=20261022（开场 r15–r19 就是它）。
// ⚠ 机制账：control_after_generate 是前端 UI 行为，API 提交根本不理会——后端只认载荷里的字面 seed。
// 所以随机化必须在构建期注入；w[5] 与 named 仍写 'fixed'，两处保持一致（写 randomize 反而显示与行为不符）。
// 另注意：seed 进一采指纹（插件按 timeline+seed+采样参数认段缓存），换 seed ⇒ 全部段 MISS ⇒ 整段重采，
// 这正是重掷要的语义；但拿 --cache= 钉旧缓存复算时要把 seed 一起钉回。
const SEED_ARG = (ARGV.find(a => a.startsWith('--seed=')) || '').slice(7);
const SEED = SEED_ARG ? Number(SEED_ARG) : Math.floor(Math.random() * 2147483647);
if (!Number.isInteger(SEED) || SEED < 0 || SEED > 2147483647) throw new Error(`--seed 要 0–2147483647 的整数，收到 "${SEED_ARG}"`);
const TASK = 'r2v — 参考主体生视频(Reference to Video)';

const align17 = n => { let x = Math.max(5, n | 0); while (x % 17 !== 5) x += 1; return x; };
const uiFrames = sec => { const n = Math.max(5, Math.round(sec * FPS)); return n + (((5 - (n % 17)) % 17 + 17) % 17); };

const segs = SUB.segments.map(sg => {
  const sp = path.join(PAY, `${sg.key}.submit.json`);
  if (!fs.existsSync(sp)) throw new Error(`没有 ${sg.key}.submit.json，先跑 node shots/check.mjs`);
  const sub = JSON.parse(fs.readFileSync(sp, 'utf8'));
  const pf = path.join(PAY, `${sg.key}.en.txt`);
  const prompt = fs.readFileSync(pf, 'utf8');
  const refs = (sub.refs || []).map(r => {
    const remote = REMOTE[r.file];
    if (!remote) throw new Error(`${sg.key} 的参考图 ${r.file} 在 ep1_manifest 里没有 remote 名，传不上导演台`);
    return { label: r.label, local: r.file, imageFile: remote };
  });
  const aud = (sub.ref_audios || []).slice().sort((a, b) => /\d+/.exec(a.label)[0] - /\d+/.exec(b.label)[0])
    .map((a, k) => ({
      label: a.label, local: a.file, audioFile: a.on_ks,
      fileName: a.on_ks.split('/').pop(), subfolder: a.on_ks.includes('/') ? a.on_ks.split('/').slice(0, -1).join('/') : '',
      type: 'input', index: k,
    }));
  return { key: sg.key, cn_title: sg.cn_title, contains: sub.contains, dur: sub.durationSec,
           frames: sub.frameCount, realDur: sub.realDurationSec, prompt, refs, refAudios: aud,
           negativePrompt: sub.negative_prompt, words: sub.prompt_words };
});

// —— 只留要点名的段（调试用的子集；段号按 EP1.json 的顺序连续取，承接才有意义） ——
if (SEGS_ARG.length) {
  const unknown = SEGS_ARG.filter(k => !segs.some(s => s.key === k));
  if (unknown.length) throw new Error(`--segs 里没有这几段：${unknown.join(',')}（可选 ${segs.map(s => s.key).join('/')}）`);
  const keep = segs.filter(s => SEGS_ARG.includes(s.key)).map(s => s.key);
  const first = segs.findIndex(s => s.key === keep[0]), last = segs.findIndex(s => s.key === keep[keep.length - 1]);
  if (last - first + 1 !== keep.length) throw new Error(`--segs 要连续取（段间承接靠前后顺序），现在拿到的是 ${keep.join(',')}`);
  segs.splice(0, segs.length, ...segs.slice(first, last + 1));
}
// 段键可以带字母后缀（SEG-2B = 10-23 从 SEG-2 拆出来的反应镜；SEG-8B = 10-24 从 SEG-8 拆的反应镜）；只取数字会让 cache_name 变成 1-2-2，两段撞同一个缓存目录。
// 10-24：EP1.json 已长到 11 段，原来整片时写死的 '1-10'/镜1-10 不再对——一律按实际段键拼。
const SEG_NUMS = segs.map(s => s.key.replace(/^SEG-/, ''));
const SEG_TAG = SEG_NUMS.join('-');   // 进 cache_name/文件名前缀，只用 ASCII
const SEG_NAME = '镜段' + SEG_NUMS.join('-'); // 给人看的中文段号（段不是镜，前缀带上段字）

// --nocont 打错段名 = 那条承接根本没摘掉，白跑一采 ⇒ 先对账再往下走
if (NOCONT.length) {
  const unknown = NOCONT.filter(k => !segs.some(s => s.key === k));
  if (unknown.length) throw new Error(`--nocont 里有不在本批段里的键：${unknown.join('、')}（本批=${segs.map(s => s.key).join(',')}）`);
  if (!CONT) throw new Error('--nocont 要配 --cont 才有意义（承接本来就是关的）');
}
// —— 链深熔断（Dramake 借鉴①，10-25 落地）：真开了承接（有 pin 段）才拦；不承接的独立段各起各的链 ——
const PINNED = CONT > 0 && segs.length > 1 && segs.slice(1).some(s => !NOCONT.includes(s.key));
if (PINNED && CHAIN >= 3) {
  throw new Error(`链深熔断：本跑开承接且 chain=${CHAIN}，已到硬上限 3。禁止再沿上一段片尾续写——` +
    `回到验收通过的那条母版（已定稿 take），把漂移止住的段从母版重开链（--chain=0），再一手段一手段往前走。` +
    `跨场或画面已见身份/服装/材质漂移时，哪怕计数没到 3 也照样回母版（那半归眼，这里只兜计数）。`);
}
if (PINNED && CHAIN === 2) console.log('（链深预警：chain=2，离熔断线 3 只剩一手。这一跑回来先看承接头有没有漂移，有就别再续，回母版重开。）');
// —— 时长/帧数自洽：整数时长 → 17k+5 网格 → 必须复算回 submit.json 里那个帧数 ——
for (const s of segs) {
  if (!Number.isInteger(s.dur) || s.dur < 4 || s.dur > 15) throw new Error(`${s.key} dur ${s.dur} 不是 4–15 的整数`);
  const f = uiFrames(s.dur);
  if (f !== s.frames) throw new Error(`${s.key}：时长 ${s.dur}s 反推的帧数是 ${f}，和载荷里的 ${s.frames} 对不上`);
  if (f !== align17(f)) throw new Error(`${s.key}：${f} 不在 17k+5 网格上`);
}
let acc = 0;
segs.forEach(s => { s.start = acc; acc += s.frames; });
const TOTAL = acc;
// 只装子集时段帧数合计必然小于全片 meta.totalFrames，这条闸只在全片时装
const EXPECT = segs.length === SUB.segments.length && SUB.meta ? SUB.meta.totalFrames : null;
if (EXPECT && EXPECT !== TOTAL) throw new Error(`段帧数合计 ${TOTAL} 与 EP1.json 的 meta.totalFrames ${EXPECT} 不一致`);

// —— 公共参考图（10-24 用户指令：场次重复用到的图放公共参数，素材组不再逐段重复贴）——
// 机制账（插件 plan.py:215 merge_indexed_refs + external_groups.py:654）：
//   仅 r2v 且 commonEnabled=true 时 global.refs 才参与合并；按 index 槽位合并，同槽冲突"组内优先"。
// 所以只有"批内每一段在同一槽位都是同一张图"才准挪进公共参数（交集），且段内剩余 refs 保持原 index
// 不重排——合并后 图片N 的编号与提示词里的 <图片N> 引用一字不差。
const ORIG_REFS = segs.map(s => s.refs.map((r, k) => ({ index: k, imageFile: r.imageFile })));
const COMMON_IMG = (() => {
  if (!segs.length) return [];
  const n = Math.min(...segs.map(s => s.refs.length));
  const out = [];
  for (let k = 0; k < n; k++) {
    const f = segs[0].refs[k].imageFile;
    if (segs.every(s => s.refs[k] && s.refs[k].imageFile === f)) out.push({ index: k, imageFile: f });
  }
  return out;
})();
segs.forEach((s, i) => { s.localRefs = ORIG_REFS[i].filter(x => !COMMON_IMG.some(c => c.index === x.index)); });
const COMMON_ON = !!(COMMON || COMMON_IMG.length);   // 只有公共图没有公共提示词时也要开闸，否则 global.refs 不进合并

function timeline() {
  return JSON.stringify({
    version: 5, editMode: 'segment', totalFrames: TOTAL, frameRate: FPS,
    video: { fileName: '', videoFile: '', subfolder: '', type: 'input', frames: [], frameMap: [], sourceFrameCount: 0, deletedSourceRanges: [] },
    videoClips: [],
    global: { taskType: TASK, prompt: COMMON, commonEnabled: COMMON_ON, refs: COMMON_IMG.map(c => ({ ...c, fileName: '', type: 'input', subfolder: '' })), referenceVideo: { videoFile: '', fileName: '', type: 'input', subfolder: '' },
              continuousReference: false, genImage: { imageFile: '' }, refAudios: [], refVideos: [] },
    output: { mode: 'fixed', aspectRatio: '16:9 (宽屏)', megapixels: T.megapixels, multiple: 32,
              longEdge: T.width, width: T.width, height: T.height, maxExportFrames: 0, exportMode: EXPORT_MODE,
              audioMode: 'generate', exportSourceImages: false, exportPreFaceRefine: false, refImageSize: REF_SIZE,
              // 段间承接：--cont=22 才开（官方 Motion Context 基线就是 22，snap 表 5/22/39/56）。
              // 开闸要两个条件都满足：output.continuityEnabled + 本段 continuityFromPrev（缺省即 true，段 0 恒不 pin）。
              // 这里显式写出来，是为了让 JSON 自己说清"哪一段在承接上一段"，不靠插件的默认值。
              continuityEnabled: CONT > 0, continuityOverlapFrames: CONT || 22, continuityMode: 'guide', continuityRedraw: 0.1, continuityKeepTail: true },
    runSelectEnabled: false, runSelection: [],
    segments: segs.map((s, i) => ({
      id: 'ep1-' + s.key.toLowerCase(), start: s.start, length: s.frames, frameCount: s.frames, durationSec: s.dur,
      prompt: s.prompt, negativePrompt: s.negativePrompt, taskType: '',
      refs: s.localRefs.map(r => ({ index: r.index, imageFile: r.imageFile, fileName: '', type: 'input', subfolder: '' })),
      // 参考音频只写 KS 认的那五个键（形状照 KS 上跑通过的沙丘 `EP1_full.json`：audioFile/fileName/type/subfolder/index）。
      // label/local 是我自己账上的东西，塞进 timeline 等于给导演台的解析器加没验证过的字段，不值当冒这个险。
      refAudios: s.refAudios.map(a => ({ audioFile: a.audioFile, fileName: a.fileName, type: a.type, subfolder: a.subfolder, index: a.index })),
      refVideos: [], genImage: { imageFile: '', fileName: '' },
      startImage: null, endImage: null,
      referenceVideo: { videoFile: '', fileName: '', type: 'input', subfolder: '' },
      continuityFromPrev: CONT > 0 && i > 0 && !NOCONT.includes(s.key), refImageSize: REF_SIZE, loras: [], previewFps: FPS,
    })),
    timelineMode: 'prompt_batch',
    width: T.width, height: T.height, refMaxSize: T.ref_max,
    gen: { defaultFrameCount: segs[0].frames },
    keyframes: [], durationSec: segs[0].dur, shots: [],
  });
}

const OUT = path.join(ROOT, T.suffix.replace('{SEG}', SEG_NAME));
const RUN_TAG = `ep1_seg${SEG_TAG}_${TIER}step${CONT ? '_c' + CONT : ''}${REV ? '_r' + REV : ''}`;
const CACHE = CACHE_ARG || RUN_TAG;
if (CACHE_ARG && CACHE_ARG === RUN_TAG) console.log('（--cache 与默认 RUN_TAG 同名，等于没钉）');

if (VERIFY) {
  const wf = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const n12 = wf.nodes.find(x => x.id === 12);
  const tl = JSON.parse(n12.widgets_values_named.timeline_data);
  const rows = tl.segments.map((s, i) => `${s.id} ${segs[i].key} start ${s.start} ${s.frameCount}帧/${s.durationSec}s refs[${[...tl.global.refs, ...s.refs].sort((a, b) => a.index - b.index).map(r => r.imageFile).join(' + ')}]（公共 ${tl.global.refs.length}＋组内 ${s.refs.length}） aud[${(s.refAudios || []).map((a, k) => (segs[i].refAudios[k] || {}).label + '→' + a.audioFile).join(' + ') || '—'}] prompt ${s.prompt.length}B 与载荷${s.prompt === segs[i].prompt ? '逐字节一致' : '≠≠≠'}`);
  const shapeBad = tl.segments.flatMap(s => (s.refAudios || []).filter(a => Object.keys(a).sort().join() !== 'audioFile,fileName,index,subfolder,type').map(a => `${s.id} ${a.audioFile}`));
  const audBad = tl.segments.map((s, i) => [s, segs[i]]).filter(([s, i]) => (s.refAudios || []).length !== i.refAudios.length
    || (s.refAudios || []).some((a, k) => a.audioFile !== i.refAudios[k].audioFile || a.index !== k));
  console.log(`读回 ${path.basename(OUT)}：档=${n12.widgets_values_named.steps}步 ${n12.widgets_values_named.width}x${n12.widgets_values_named.height} shift ${n12.widgets_values_named.shift_video}/${n12.widgets_values_named.shift_audio} seed ${n12.widgets_values_named.seed} 合计 ${tl.totalFrames} 帧 = ${(tl.totalFrames / FPS).toFixed(2)}s`);
  rows.forEach(r => console.log('  ' + r));
  const pos = n12.widgets_values, named = n12.widgets_values_named;
  const pairs = [['task_type', 0], ['global_prompt', 1], ['seed', 4], ['frame_rate', 6], ['width', 7], ['height', 8], ['ref_max_size', 9], ['total_frames', 10], ['timeline_data', 11], ['steps', 13], ['shift_video', 16], ['shift_audio', 17], ['cache_name', 25]];
  const mism = pairs.filter(([k, i]) => JSON.stringify(pos[i]) !== JSON.stringify(named[k]));
  console.log(`  位置数组 vs named：${mism.length ? '✗ 不一致 ' + mism.map(m => m[0]).join(',') : `✓ ${pairs.length} 项全一致`}`);
  // 承接与 seed 是这一跑的验收点，读回来必须与命令行给的一致（段 0 恒不 pin 是插件的规定）
  const wantCn = i => CONT > 0 && i > 0 && !NOCONT.includes(segs[i].key);
  const cnWant = tl.segments.map((s, i) => [s, i]).filter(([s, i]) => s.continuityFromPrev !== wantCn(i));
  const setBad = [
    SEED_ARG ? (named.seed === SEED ? null : `seed ${named.seed} ≠ ${SEED}`) : null,   // 没给 --seed 时它是构建期随机值，只按文件里读回来的数对账（行223已打印），不做等值比较
    named.cache_name === CACHE ? null : `cache_name ${named.cache_name} ≠ ${CACHE}`,
    tl.output.exportMode !== EXPORT_MODE ? `exportMode 盘上=${tl.output.exportMode} ≠ --export=${EXPORT_MODE}` : null,
    tl.output.continuityEnabled === (CONT > 0) ? null : `continuityEnabled ${tl.output.continuityEnabled} ≠ ${CONT > 0}`,
    CONT && tl.output.continuityOverlapFrames !== CONT ? `continuityOverlapFrames ${tl.output.continuityOverlapFrames} ≠ ${CONT}` : null,
    named.width !== T.width || named.height !== T.height ? `画布 ${named.width}x${named.height} ≠ ${T.width}x${T.height}` : null,
    // 公共参数三处必须同值：timeline.global（插件读它拼段提示词）、widget named、widget 位置数组
    COMMON_ON && tl.global.commonEnabled !== true ? `global.commonEnabled ${tl.global.commonEnabled} ≠ true：公共参数（含公共参考图）不会生效` : null,
    COMMON && tl.global.prompt !== COMMON ? 'timeline.global.prompt 与 EP1.json 的 commonPrompt.en 不一致' : null,
    COMMON && (named.global_prompt !== COMMON || pos[1] !== COMMON) ? 'widget global_prompt（named 或位置数组）没填公共参数' : null,
    // 公共参考图等价闸：global.refs ⊕ 组内 refs 按槽位合并后，必须与该段原来的直填清单逐槽一致
    ...tl.segments.map((s, i) => {
      const merged = [...tl.global.refs, ...s.refs].sort((a, b) => a.index - b.index).map(r => r.imageFile);
      const want = ORIG_REFS[i].map(r => r.imageFile);
      return merged.join('|') === want.join('|') ? null : `${segs[i].key} 合并后 refs[${merged.join(' + ')}] ≠ 原[${want.join(' + ')}]`;
    }),
    tl.global.refs.length !== COMMON_IMG.length ? `global.refs ${tl.global.refs.length} 张 ≠ 交集 ${COMMON_IMG.length} 张` : null,
    // 参考图尺寸：output 与每段必须同值且等于 --refsize（match 会把 4K 参考缩到画布，细节白给）
    tl.output.refImageSize !== REF_SIZE || tl.segments.some(s => s.refImageSize !== REF_SIZE)
      ? `refImageSize 盘上=出 ${tl.output.refImageSize}/段 ${[...new Set(tl.segments.map(s => s.refImageSize))].join(',')} ≠ --refsize=${REF_SIZE}` : null,
    ...cnWant.map(([, i]) => `段 ${i} continuityFromPrev 与 --cont 不符`),
  ].filter(Boolean);
  console.log('  承接/seed/缓存账：' + (setBad.length ? '✗ ' + setBad.join('；') : `✓ seed ${named.seed}${SEED_ARG ? '' : '（构建期随机，复现请加 --seed=' + named.seed + '）'} · cache ${CACHE} · continuity ${CONT ? '开 ' + CONT + ' 帧，段1起各 pin 前一段' + (NOCONT.length ? `（${NOCONT.join('、')} 换场，不 pin）` : '') : '关'}`));
  const tl2 = JSON.parse(pos[11]);
  console.log('  两份 timeline 是否同一串：' + (pos[11] === named.timeline_data ? '✓' : '✗'));
  console.log('  段数 ' + tl2.segments.length + '／continuityEnabled ' + tl2.output.continuityEnabled + '／LoRA ' + (wf.nodes.find(x => x.id === 16).mode === 4 ? 'Bypass' : '挂着 ' + wf.nodes.find(x => x.id === 16).widgets_values[0]));
  // 二采链：档上带 refine 就必须"节点接通、参数逐项对"，否则 Queue 会静默只出一采（10-23 前那几跑就是全 Bypass 状态）。
  {
    const ids = [23, 30, 31, 32, 33, 38];
    const on = ids.map(id => wf.nodes.find(x => x.id === id)).filter(n => n && n.mode !== 4).length;
    const wantOn = !T.refine ? 0 : (REF_SAGE === 'off' ? 4 : 6);
    if (!T.refine) console.log('  二采链：' + (on === 0 ? '✓ 六个节点全 Bypass（本档只一采）' : `✗ 有 ${on} 个节点没 Bypass`));
    else {
      const R = T.refine;
      const n23 = wf.nodes.find(x => x.id === 23), n30 = wf.nodes.find(x => x.id === 30), n32 = wf.nodes.find(x => x.id === 32);
      const n33 = wf.nodes.find(x => x.id === 33), n38 = wf.nodes.find(x => x.id === 38);
      const bad = [];
      if (on !== wantOn) bad.push(`二采链接通 ${on} 个节点，本档该是 ${wantOn} 个（--refsage=${REF_SAGE}：off 时 30/31 必须静音）`);
      // 二采真正吃的模型是谁：按 links 表回查 38.refine_model 的源头，别只看节点是不是活着
      const rlink = (n38.inputs || []).find(i => i.name === 'refine_model');
      const rsrc = rlink && rlink.link != null ? (wf.links.find(x => x[0] === rlink.link) || [])[1] : null;
      const wantSrc = REF_SAGE === 'off' ? 32 : 31;
      if (rsrc !== wantSrc) bad.push(`38.refine_model 连的是节点 ${rsrc}，--refsage=${REF_SAGE} 要求它连 ${wantSrc}`);
      const slink = (n33.inputs || []).find(i => i.name === 'model');
      const ssrc = slink && slink.link != null ? (wf.links.find(x => x[0] === slink.link) || [])[1] : null;
      if (ssrc !== wantSrc) bad.push(`33 BasicScheduler.model 连的是节点 ${ssrc}，README 要求接"和二采相同的 MODEL"（这里该是 ${wantSrc}）`);
      const chk = (n, key, want) => { const got = n.widgets_values_named ? n.widgets_values_named[key] : undefined;
        if (String(got) !== String(want)) bad.push(`${n.id}·${n.type}·${key} = ${got} ≠ ${want}`);
        const i = Object.keys(n.widgets_values_named).indexOf(key);
        if (i >= 0 && String(n.widgets_values[i]) !== String(got)) bad.push(`${n.id}·${key} 位置数组(${n.widgets_values[i]}) 与 named 不一致`); };
      chk(n23, 'unet_name', R.unet); chk(n32, 'lora_name', R.lora);
      if (REF_SAGE !== 'off') chk(n30, 'sage_attention', 'sageattn_qk_int8_pv_fp8_cuda');
      chk(n33, 'scheduler', R.scheduler); chk(n33, 'steps', R.steps); chk(n33, 'denoise', R.denoise);
      chk(n38, 'mode', R.mode); chk(n38, 'upscale_method', R.upscale_method); chk(n38, 'latent_upscale_model', R.latent_upscale_model);
      chk(n38, 'sampler', R.sampler); chk(n38, 'passes', R.passes); chk(n38, 'seed_mode', R.seed_mode);
      chk(n38, 'seed', SEED); chk(n38, 'aspect_ratio', R.aspect_ratio); chk(n38, 'megapixels', R.megapixels);
      chk(n38, 'skip_fl2v', R.skip_fl2v); chk(n38, 'confirm_first_pass', R.confirm_first_pass);
      chk(n38, 'enable_latent_chunking', R.enable_latent_chunking); chk(n38, 'enable_tiling', R.enable_tiling);
      console.log('  二采链：' + (bad.length ? '✗ ' + bad.join('；')
        : `✓ ${R.unet.replace('.safetensors', '')} + ${R.lora.replace('.safetensors', '')} · 调度 ${R.scheduler}/${R.steps}步/denoise ${R.denoise} · ${R.mode}:${R.upscale_method} → ${R.megapixels}MP · confirm_first_pass 开 · seed ${R.seed_mode}`));
      setBad.push(...bad);
    }
  }
  console.log('  段参考音频对号：' + (audBad.length ? '✗ ' + audBad.map(([s]) => s.id).join(',') : '✓ 每段的 refAudios 与 submit.json 一致，index 按 <Audio N> 顺序'));
  console.log('  参考音频字段形状：' + (shapeBad.length ? '✗ 多了 KS 那份跑通过的形态里没有的键：' + shapeBad.join(' / ') : '✓ 每条只有 audioFile/fileName/type/subfolder/index（与沙丘 EP1_full.json 同形，不给导演台的解析器加未验证字段）'));
  // 每段音频条数：插件源码 conditioning.py:260 是硬上限 3 条（ValueError），超了直接崩，这条当硬闸。
  const capBad = tl.segments.filter(s => (s.refAudios || []).length > 3).map(s => `${s.id} ${s.refAudios.length} 条`);
  // 总秒数没有官方上限可引（只查到"每段 ≤3 条 / 单条 5.17–15.08s"），所以这里只报数并按 5s 窗×3=15s 的推测线提醒，不参与退出码。
  const VS = JSON.parse(fs.readFileSync(path.join(ROOT, 'shots', 'voices.json'), 'utf8')).voices;
  const secByKs = {};
  for (const v of Object.values(VS)) if (v.files && v.files.ks_wav) secByKs[v.files.ks_wav] = ((v.files.qc || {}).seconds) ?? null;
  const audSec = tl.segments.filter(s => (s.refAudios || []).length).map(s => {
    const sArr = (s.refAudios || []).map(a => secByKs[a.audioFile]);
    const tot = sArr.reduce((t, x) => t + (x || 0), 0);
    return `${s.id} ${s.refAudios.length} 条/${sArr.map(x => x === null ? '未测' : x + 's').join('+')}=${tot.toFixed(2)}s${tot > 15 ? ' ⚠ 超我按 5s 窗×3 推的提醒线（官方没公布这个上限）' : ''}`;
  });
  console.log('  每段音频条数：' + (capBad.length ? '✗ 超 3 条会 ValueError（conditioning.py:260）：' + capBad.join(',') : '✓ ≤3 条') + (audSec.length ? '；' + audSec.join(' ／ ') : ''));
  process.exit(mism.length || setBad.length || tl2.segments.length !== segs.length || audBad.length || capBad.length ? 1 : 0);
}

const wf = JSON.parse(fs.readFileSync(BASE_PATH, 'utf8'));
wf.id = 'ym-ep1-' + RUN_TAG;
const n12 = wf.nodes.find(x => x.id === 12);
const n14 = wf.nodes.find(x => x.id === 14);
const n16 = wf.nodes.find(x => x.id === 16);
const n13 = wf.nodes.find(x => x.id === 13);
for (const n of wf.nodes) if (n.type === 'SaveVideo' && n.widgets_values_named) {
  n.widgets_values[0] = `video/${RUN_TAG}`;
  n.widgets_values_named.filename_prefix = `video/${RUN_TAG}`;
}

const tl = timeline();
const w = n12.widgets_values;
w[0] = TASK; w[1] = COMMON; w[3] = 1; w[4] = SEED; w[5] = 'fixed';
w[6] = FPS; w[7] = T.width; w[8] = T.height; w[9] = T.ref_max; w[10] = TOTAL; w[11] = tl;
w[13] = T.steps; w[14] = 'res_multistep'; w[15] = 'simple';
w[16] = T.shift_video; w[17] = T.shift_audio;
w[21] = true;                                  // clear_vram_between_segments
Object.assign(n12.widgets_values_named, {
  task_type: TASK, global_prompt: COMMON, cfg: 1, seed: SEED, control_after_generate: 'fixed',
  frame_rate: FPS, width: T.width, height: T.height, ref_max_size: T.ref_max,
  total_frames: TOTAL, timeline_data: tl, steps: T.steps, sampler: 'res_multistep', scheduler: 'simple',
  shift_video: T.shift_video, shift_audio: T.shift_audio,
  export_source_images: false, export_pre_face_refine: false,
  clear_vram_between_segments: true, clear_vram_before_refine: false,
});
n12.widgets_values_named.cache_name = CACHE;
w[25] = CACHE;                                   // cache_name 的位置下标（基准里是 25）

n14.widgets_values[0] = 'sageattn_qk_int8_pv_fp8_cuda';
n14.widgets_values_named.sage_attention = 'sageattn_qk_int8_pv_fp8_cuda';
if (T.lora) { n16.mode = 0; n16.widgets_values[0] = T.lora; n16.widgets_values_named.lora_name = T.lora; n16.widgets_values_named.strength_model = 1; }
else { n16.mode = 4; }                            // 不加速的档把 LoRA 节点 Bypass
const REFINE_IDS = [23, 30, 31, 32, 33, 38];      // 二采链：w4a8 UNET → 4步Turbo LoRA → sage → mem-eff → 调度器 → Refine
if (T.refine) {
  const R = T.refine;
  const byId = id => { const n = wf.nodes.find(x => x.id === id); if (!n) throw new Error(`基准图里没有节点 ${id}，二采链接不出来`); return n; };
  const setW = (n, i, key, val) => { n.widgets_values[i] = val; if (n.widgets_values_named) n.widgets_values_named[key] = val; };
  const n23 = byId(23), n30 = byId(30), n31 = byId(31), n32 = byId(32), n33 = byId(33), n38 = byId(38);
  [n23, n30, n31, n32, n33, n38].forEach(n => { n.mode = 0; });
  setW(n23, 0, 'unet_name', R.unet);  setW(n23, 1, 'weight_dtype', 'default');
  setW(n32, 0, 'lora_name', R.lora);  setW(n32, 1, 'strength_model', 1);
  setW(n30, 0, 'sage_attention', 'sageattn_qk_int8_pv_fp8_cuda');   // 与一采同：sm89 上 auto 会崩
  setW(n30, 1, 'allow_compile', false);
  // —— B 案：--refsage=off 时把 30/31 静音，让 32 的输出直接接进 38.refine_model 与 33.model ——
  // 改链接要同时动三处：links 表里的源头、目标节点 inputs[].link 之外，还有源节点 outputs[].links（前端与
  // 一些校验按它找下游）。wf_api.mjs 只带 mode===0 的节点进 API，静音掉的 30/31 自然不进载荷。
  const rewireTo32 = () => {
    const outSlot = (n32.outputs || []).findIndex(o => o.type === 'MODEL');
    if (outSlot < 0) throw new Error('节点 32 没有 MODEL 输出口，摘不了 sage');
    for (const [nid, iname] of [[38, 'refine_model'], [33, 'model']]) {
      const tgt = byId(nid);
      const slot = (tgt.inputs || []).find(i => i.name === iname);
      if (!slot || slot.link == null) throw new Error(`节点 ${nid} 的 ${iname} 没有连链接，没法改接 32`);
      const L = wf.links.find(x => x[0] === slot.link);
      if (!L) throw new Error(`links 表里找不到 link ${slot.link}（节点 ${nid}.${iname}）`);
      const oldSrc = L[1], oldSlot = L[2];
      L[1] = 32; L[2] = outSlot;
      const os = (byId(oldSrc).outputs || [])[oldSlot];
      if (os && Array.isArray(os.links)) os.links = os.links.map(x => x === L[0] ? null : x);
      const ns = n32.outputs[outSlot]; ns.links = ns.links || []; if (!ns.links.includes(L[0])) ns.links.push(L[0]);
    }
    n30.mode = 4; n31.mode = 4;
    // 30→31 之间那条线留着不动（两个都静音，wf_api 按 mode 过滤时一起不进载荷）。
    // 不要"顺手清空静音节点的下游"——清空源节点登记而目标 inputs[].link 还指着同一个 link id，
    // check_wf_schema 的"源节点未登记该线"闸会拦下（10-23 实测就撞在这条上）。
  };
  if (REF_SAGE === 'off') rewireTo32();
  setW(n33, 0, 'scheduler', R.scheduler); setW(n33, 1, 'steps', R.steps); setW(n33, 2, 'denoise', R.denoise);
  // 38 的位置数组：0 mode 1 upscale_method 2 latent_upscale_model 3 sampler 4 passes 5 seed_mode 6 seed
  //                7 control_after_generate 8 aspect_ratio 9 megapixels 10 width 11 height
  //               12 skip_fl2v 13 confirm_first_pass 14 enable_latent_chunking 15 enable_tiling 16 tile_count 17 tile_overlap
  setW(n38, 0, 'mode', R.mode); setW(n38, 1, 'upscale_method', R.upscale_method);
  setW(n38, 2, 'latent_upscale_model', R.latent_upscale_model);
  setW(n38, 3, 'sampler', R.sampler); setW(n38, 4, 'passes', R.passes); setW(n38, 5, 'seed_mode', R.seed_mode);
  setW(n38, 6, 'seed', SEED); setW(n38, 7, 'control_after_generate', 'fixed');
  setW(n38, 8, 'aspect_ratio', R.aspect_ratio); setW(n38, 9, 'megapixels', R.megapixels);
  setW(n38, 12, 'skip_fl2v', R.skip_fl2v); setW(n38, 13, 'confirm_first_pass', R.confirm_first_pass);
  setW(n38, 14, 'enable_latent_chunking', R.enable_latent_chunking); setW(n38, 15, 'enable_tiling', R.enable_tiling);
  w[22] = true; n12.widgets_values_named.clear_vram_before_refine = true;  // 一采模型 40GB 不卸，二采的 w4a8 再进来必爆 49GB
} else {
  REFINE_IDS.forEach(id => { const n = wf.nodes.find(x => x.id === id); if (n) n.mode = 4; });
}

const LAYER_SHOTS = segs.length === SUB.segments.length ? '（另有两镜走图层，不在这里）' : '';
const note = [
  `《数字一鸣》EP1 ${SEG_NAME} ${T.refine ? '二采' : '一采'} · ${T.name}`,
  `提交单位是段：${segs.length} 段装 ${segs.reduce((a, s) => a + s.contains.length, 0)} 镜${LAYER_SHOTS} · 合计 ${TOTAL} 帧 = ${(TOTAL / FPS).toFixed(2)}s @${FPS}fps`,
  segs.map((s, i) => `  ${s.key} ${s.cn_title}｜${s.dur}s/${s.frames}帧 start ${s.start}｜${s.prompt.length} 字符｜refs ${s.refs.map(r => r.imageFile).join(' + ')}${s.refAudios.length ? `｜音频 ${s.refAudios.map(a => a.label + ' ' + a.audioFile).join(' + ')}` : ''}`).join('\n'),
  `采样：steps ${T.steps} · ${T.width}x${T.height}=${T.megapixels}MP（ref_max ${T.ref_max}）· res_multistep + simple · shift_video ${T.shift_video} / shift_audio ${T.shift_audio} · cfg 1 · seed ${SEED}（${SEED_ARG ? '命令行钉的' : '本次构建随机——要复现这一跑就 --seed=' + SEED}；全段共用，二采 seed_mode=inherit 也认这一个）`,
  `LoRA：${T.lora ? T.lora + '（8 步 Turbo 的 768p 规格组，配 shift_video 6；本档画布不比它高，安全）' : '不挂（不加速档）'}`,
  ...(T.refine ? [`二采：${T.refine.unet} + ${T.refine.lora} · BasicScheduler ${T.refine.scheduler}/${T.refine.steps}步/denoise ${T.refine.denoise} · mode ${T.refine.mode}:${T.refine.upscale_method}（${T.refine.latent_upscale_model}）→ ${T.refine.megapixels}MP · sampler ${T.refine.sampler} · passes ${T.refine.passes} · seed_mode ${T.refine.seed_mode} · confirm_first_pass ${T.refine.confirm_first_pass}（没有匹配的一采缓存时它只写一采，不会瞎二采）`] : []),
  `段缓存 cache_name=${CACHE}（这是这一跑的专属目录，不会撞旧缓存；同名目录会命中旧缓存，改完提示词重跑前先清 output/minimax_seg_cache/ 下这个名。二采必须用 --cache= 指到验过的那份一采缓存上，否则插件算出的"一采指纹"对不上，Queue 只会重写一采）`,
  CONT ? `段间承接 continuity：开，重叠 ${CONT} 帧（官方 Motion Context 基线，snap 表 5/22/39/56 里的整数档）；${segs.filter((s, i) => i > 0 && !NOCONT.includes(s.key)).map(s => s.key).join('、')} 各 pin 前一段的片尾，段 0${NOCONT.length ? ' 与 ' + NOCONT.join('、') : ''} 不 pin（换场段一承接就会把上一场的构图再演几秒）。` : '段间承接 continuity：关，各段独立采样。',
  `SageAttention（一采链 13/14 那对）=sageattn_qk_int8_pv_fp8_cuda（sm89 上 auto 会崩，别改回 auto）。二采链 23/30/31/32/33/38 ` +
    (!T.refine ? '全 Bypass（本档只一采）。'
      : REF_SAGE === 'off'
        ? '已接通但二采那对 sage 补丁整对摘掉（--refsage=off：30/31 mode=MUTE，38.refine_model 与 33.model 直接接 32 的 MODEL 输出口）；一采那两对不动，clear_vram_before_refine 仍开。refine 慢 30-50% 是代价。'
        : '已接通（clear_vram_before_refine 开：一采模型不卸，二采的 w4a8 进来必爆 49GB）。'),
  '要读的参考图必须已经在 KS 的 input 目录里（导演台只认 input 里的文件名）：',
  [...new Set(segs.flatMap(s => s.refs.map(r => `  ${r.imageFile}  ← 本地 ${r.local}`)))].join('\n'),
  ...(segs.some(s => s.refAudios.length) ? [
    '要读的参考音频同样必须在 KS 的 input 目录里（导演台该段的"参考音频"按这里的顺序对号 <Audio 1>, <Audio 2>…）：',
    [...new Set(segs.flatMap(s => s.refAudios.map(a => `  ${a.audioFile}  ← 本地 ${a.local}`)))].join('\n'),
  ] : []),
].join('\n');
n13.widgets_values[0] = note;
if (n13.widgets_values_named) n13.widgets_values_named.text = note;

fs.writeFileSync(OUT, JSON.stringify(wf), 'utf8');
// 落一行 runs.json 台账：交付名(RUN_TAG)/工作流文件 → seed/rev/cache/段表/载荷指纹，事后任一视频都能反查这一跑（用户 10-24 口径）
{
  let L = []; try { L = JSON.parse(fs.readFileSync(RUNS, 'utf8')); } catch { /* 首条 */ }
  L.push({
    at: new Date().toISOString(), file: path.basename(OUT), run_tag: RUN_TAG, tier: TIER, rev: REV || null,
    cache: CACHE, seed: SEED, seed_pinned: !!SEED_ARG, cont: CONT || 0, nocont: NOCONT, chain: CHAIN,
    qc_status: '待验', accepted_ranges: null,
    fps: FPS, total_frames: TOTAL,
    segs: segs.map(s => ({ key: s.key, dur: s.dur, frames: s.frames })),
    payload_sha256: crypto.createHash('sha256').update(JSON.stringify(tl)).digest('hex').slice(0, 16),
    pid: null,
  });
  fs.writeFileSync(RUNS, JSON.stringify(L, null, 1));
  console.log(`  台账 += shots/runs.json 第 ${L.length} 条（${RUN_TAG} · seed ${SEED} · payload ${crypto.createHash('sha256').update(JSON.stringify(tl)).digest('hex').slice(0, 16)}）`);
}
console.log(`✓ 写了 ${path.relative(COMFY, OUT)}（${(fs.statSync(OUT).size / 1024).toFixed(0)} KB）· 档 ${T.name}`);
console.log(`  ${segs.length} 段 ${TOTAL} 帧 = ${(TOTAL / FPS).toFixed(2)}s · steps ${T.steps} · ${T.width}x${T.height} · shift ${T.shift_video}/${T.shift_audio} · seed ${SEED}`);
segs.forEach(s => console.log(`  ${s.key} ${s.dur}s/${s.frames}帧 start ${String(s.start).padStart(4)} refs ${s.refs.length} 张 ${s.prompt.length} 字符`));
console.log(`  seed ${SEED}${SEED_ARG ? '（钉）' : '（随机·复现用 --seed=' + SEED + '）'} · cache_name ${CACHE}${CACHE_ARG ? '（--cache 钉的，输出文件仍叫 ' + RUN_TAG + '）' : ''} · continuity ${CONT ? '开 ' + CONT + ' 帧' : '关'} · chain ${CHAIN}${PINNED ? '（' + (CHAIN === 0 ? '母版重开' : '第 ' + CHAIN + ' 手续写') + '）' : ''} · export ${EXPORT_MODE}${EXPORT_MODE === 'segments' ? '（每段落盘 seg_XXXX.mp4，崩了不白烧）' : ''} · refImageSize ${REF_SIZE}${REF_SIZE === 'match' ? '（match=参考图缩到画布，4K 源细节进不了编码器；要吃细节加 --refsize=max）' : ''}`);
console.log(`  自检：node shots/build_director.mjs --verify --tier=${TIER}` + (SEGS_ARG.length ? ` --segs=${SEGS_ARG.join(',')}` : '') + (CONT ? ` --cont=${CONT}` : '') + (NOCONT.length ? ` --nocont=${NOCONT.join(',')}` : '') + (REV ? ` --rev=${REV}` : '') + (CACHE_ARG ? ` --cache=${CACHE_ARG}` : '') + (REF_SIZE_RAW ? ` --refsize=${REF_SIZE}` : '') + (CHAIN ? ` --chain=${CHAIN}` : '') + (EXPORT_MODE !== 'all' ? ` --export=${EXPORT_MODE}` : '') + (T.refine ? ` --refsage=${REF_SAGE}` : '') + REF_OVERRIDES.map(([k, v]) => ` ${k}=${v}`).join(''));
