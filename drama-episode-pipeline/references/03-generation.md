# S5：一采提交（定版路线）

## 路线定版（10-27 订正：一采与二采两条都活着，各有适用面）

- **EP1 开场成片（已锁死）走的是**：int8 + 8步 Turbo @0.7MP（1152×640）→ 后期 spandrel SR 到 1920×1080。这条不变，EP1 不返工。
- **EP2 起交付口径=二采 1.0MP（1376×768）**（用户 10-26 指令"做出 EP2 完整 1.0MP 成片"）。10-23 那版"二采作废"结论**只成立于 refine/upscale 重采样档**——噪声与长段崩两条病都在重采样这一支上。**10-27 定档= `--refmode=upscale` @1.0MP**（用户裁决"upscale 用这个模式 按我说的来"）：文字段同日实测逐字保住（SEG-5 24/24 帧），所以**文字段与非文字段同走这一档**，不再分两条路线；`latent_upscale` 只留作"低预算快速预览"（它毁字，见"毁字机制"节）；像素超分降为兜底。**10-27 深夜终订正：EP2 实际交付把这一整档撤了——upscale@1.0MP 保字成立、稳定不成立（同一批两种失守形态各吃一段，见 ②c/②d），v8 全片改为一采+像素 SR；用户"upscale 用这个模式"的裁决按"先试到底、失败有据"执行并落账，不是按字面永久锁定。**
- 一采仍是"内容对不对"的唯一裁决层：验片不过的段不要指望二采救，二采只提分辨率不提内容。**10-27 补一条反向账：一采不只裁决内容，它还是原生文字的保真层——文字在一采画幅上本来就是对的，`latent_upscale` 会把它改坏；`upscale` 不会。**

## 二采定档（10-27 三条实测叠出来的档，硬账）

- **`refine_sampling.py:1061` 三档真实语义**：`latent_upscale`=**只放大、完全不重采样**（不发噪、不崩、**但毁画面内原生文字**）；`upscale`=解码→像素放大（lanczos / nvidia_rtx_vsr / upscale_model）→重编码→再走重采样；`refine`=同画布重采样。**定档=upscale @1.0MP（1376×768）**。
- **短 sigma + 家族不匹配的 refine UNET = 满屏彩噪**。插件 `refine_sampling.py:1078` 自带告警原文："Refine sigma pass is short. A custom refine_model without Turbo can look like noise. Unwire refine_model so the first-pass UNET (Turbo+Sage) is reused, or use a matching second-pass UNET." EP1 验过的组合是"一采 8步 Turbo LoRA + shift 6"；EP2 改 25 步无 LoRA 干净基模（shift 12）后，二采还挂 4 步 Turbo LoRA + beta/3步/denoise0.2 ⇒ rr5c/rr5d 实测满屏彩噪。**改档比改 LoRA 便宜**（旋钮不进一采指纹，零重采成本）。
- **`upscale` 档的两条死线（踩过才定的）**：① **画布 1.5MP（1696×928）必 CUDA illegal memory access**，`--refchunk=on` 无效，插件 catch 后 context 仍毒化 ⇒ 整进程 abort、40113 死透无 watchdog；`mode=refine` 同画布与 `upscale`@1.0MP 都能过 ⇒ **崩的是画布档，不是段结构**。② **承接段（pin）走 refine 会把 RSS 顶到容器 96GiB cgroup 上限即 OOM**（`free -g` 报 1007GB 是假信号，判活看 `memory.events.oom_kill` 增量 + `lsof -t -i:3080 -sTCP:LISTEN`），死点固定在 `Segment continuity: export opening grade 12f`，`enable_tiling`/`latent_chunking` 只降显存不降 RSS ⇒ **EP2 全集二采一律 nocont 硬切**（代价=段间接缝由剪辑层承担）。
- **成本账（换档要算）**：887 帧四段 @`latent_upscale` = **6.5 分钟**；@`upscale` 重采样档显著更贵且每发有崩险 ⇒ 定档后**先单段探针跑通、再整批交**，别拿四段批当探针。二采不再是"可随时重交"的轻炮，重交前查服务判活。
- **refine 旋钮不进一采指纹**（mode/chunking/denoise/tiling 全不进）⇒ 调二采参数零重采；**改 prompt 文本才进指纹** ⇒ 只该段 MISS、其余 HIT（preflight 实测 段0 MISS / 段1-3 HIT）。
- **MISS 段要交两次**：第一发补一采落 `.pre.`，第二发才 refine。整批四段结构照交（子集必被 prune，且插件会 `Segment cache pruned N stale file(s)` 删掉非本 plan 的段缓存 = 白烧 GPU）。
  - **"这一发其实只出了一采"的三条判据（10-30 EP3 SEG-8 rpb2 又踩一次，账在上一条却没人查）**：① `output/video/` 下该 run_tag **只落一个 mp4**，且 `ffprobe` 画幅仍是一采的 864×480（正常二采落两个：`_00001_`=1376×768、`_00002_`=864×480）；② 段缓存里 `seg_XXXX.pt` 与 `seg_XXXX.pre.pt` **字节数几乎相等**（已知好的二采 `.pt` 是 `.pre.pt` 的 2.55×＝面积比）；③ 节点 8 报告原文「Refine: ON … **先确认一采（无缓存只一采，有缓存则二采）**」——preflight 报 MISS 时这一发的用途**只是补缓存**，别把它当二采验片、也别写进交付账。口径：**装配后 preflight 只要有一个 MISS 段，就在台账 note 里先写死"本发只出 first-pass，refine 待发2"**，跑完立刻同载荷复交（seed/文本/档全不动 ⇒ 复交必 HIT，只花 8 步 refine 的钱）。
- **单段批二采是死路（10-30 EP3 零 GPU 抓到的第一个缺陷）**：`segment_continuity.py:192-195` → `if segment_count < 2: return False, 0` ⇒ **单段载荷的 plan 级承接被强制关掉**，于是 `continuity / continuity_overlap / continuity_mode / continuity_pipeline / continuity_redraw` 五键与那份多段一采不等 ⇒ 必 MISS ⇒ 交上去先重采一采才 refine，探针什么都测不到。**正解 = 取同一批次的前 N 段**（`--segs=SEG-1,SEG-2,…` 让 index/start 与一采同位；别从中间截，一截 start 就变）或整批装 + `set_run_selection.mjs` 只跑点名段。实测 4 段批 25 个身份键逐键相等，晋升后 preflight **4/4 HIT、需重采 0/4**。
- **"命中"的判定物只有一个：插件复算的 33 键指纹**（`segment_cache.first_pass_cache_fingerprint`）+ 同目录 `seg_%04d.pre.meta.json` 与 `.pre.av.pt` 都在。**进指纹**：index/start/end/prompt/negative/task_key/width/height/frame_rate/output_mode/ref_max/ref_image_size/refs(排序 imgN:文件名)/ref_audios/ref_videos/ref_video/ref_video_start/source_video + 承接五键（另 continuity_keep_tail、外部组 witness）；一采侧再叠 kind/seed/cfg/sampler/scheduler/steps/shift_video/shift_audio/selflift/semantic_bridge。**不进指纹**：全部 refine 旋钮、二采画布 MP、二采链上 sage/LoRA 接线、`cache_name` 本身（只是目录名）、`total_frames`、runSelect 两键。⇒ 口径：**改文本/seed/步数/画幅/承接才 MISS，换二采档不 MISS。**
- **`.pre` 晋升的正解脚本 = `promote_first_pass_cache.py`（零 GPU，通用只此一份）**：硬链接 final 侧 `.pt/.av.pt/.handoff.json` 成 `.pre.*`，`.pre.meta.json` 写的是**插件自己复算出的** expected（不是手写 ⇒ 不违反上面条"禁止的捷径"）。三道死闸：`.pre.meta.json` 已存在即拒（不许覆盖真缓存）；torch 载入 `.pt` 断言帧数==plan 的 frameCount；写回读复验 `back==exp` 不等即回滚 exit 1。用法 `python3 promote_first_pass_cache.py <wf.json> <缓存名(不含 _<节点id>)> <段下标>`。
- **`preflight_refine_cache.py` 现在区分三种 MISS（10-30 补的原版能力）**：① 无缓存（final 侧也没有 ⇒ 这跑压根没落盘）② 无 `.pre` 但 final 侧身份键逐键相等 ⇒ 直接打印该跑哪条 promote 命令（零 GPU 就能 HIT）③ 身份不符 ⇒ 逐键报差异。**"MISS"不等于"要重采"，先看是第几种。**
- **第③种里有一种是"结构性死结"，正解=像素 SR 兜底而不是凑 HIT（10-30 EP3 SEG-15 硬账）**：已通过的一采本身是**承接发**（`continuity_from_prev=true`，22 帧 pin 后 255 帧/10.625s），而本集二采一律 nocont（铁律 17 的 96GiB OOM 死线）⇒ preflight 报「差异: continuity_from_prev: 缓存=true / 载荷=false」。**这时三条路只有第三条能走**：a) 改载荷把 pin 加回去 ⇒ cont-refine 必 OOM 死服务；b) 交两次重出一发 nocont 一采 ⇒ **把他已经点过通过的那一发 255 帧换成全新 take**（判定权在他，偷换 take=作废他的判定，禁止）；c) **零重采**：拿那一发一采母本 864×480 走 `sr_segment.py`（RealESRGAN x2 → lanczos 1376×768，0.7s/帧，SEG-15 实测 179s），帧数/时长/音轨一字不动。落账口径（EP2 场A `_inv_ep2_a_sr.mjs` 先例，EP3 沿用）：**manifest 的 `refine` 条目 `pid:null` + `run_tag` 原样加后缀 `·像素SR` + `note` 写死退路原因**（一采同框对照逐字账要一起写）。**"逐字保住"这类判词必须在 SR 产物上重新量一遍**（六字+空格、角标字符数 0），不许拿一采的旧账背书。
- **缓存目录会被清掉 ⇒ 二采前先盘"在版那一发的缓存还在不在"（10-30 第二个缺陷）**：已装的旧批可能与在版一采同哈希（看着 5/5 HIT）但段下标指向**被取代的旧 take** ⇒ 会 refine 废片；独立缓存目录也可能已不在盘（EP3 SEG-5(rr4)/5B 已消失 ⇒ 那两段要 refine 只能重采 first pass）。口径：**"这一段值不值得二采"按"缓存还在不在 + 要不要陪跑重采"算，不按档位算。**
- **一采/二采"载荷逐字一致"最省的机器证明 = `payload_sha256` 对撞**：`sha256(JSON.stringify(timeline)).slice(0,16)`（装配脚本里），台账 `runs.json` 每跑记一条 ⇒ 两份同哈希即一采-facing 参数全等（比逐键 diff 快）。但注意 timeline 只含**进指纹那部分**，refine 旋钮变了不影响哈希 —— 这正是要的语义。
- **`.pre.*` 只由"会 refine 的作业"落盘（10-27 源码账，EP2 场B 实测坐实）**：`executor_core.py:631-641` `pre_cache = load_first_pass_cache(...) if (confirm_first and will_refine) or run_face_refine else None`；`executor_core.py:1326` `if (will_refine or continuity_active or run_face_refine or selflift_enabled(plan)) and not skip_first_sample: save_first_pass_cache(...)`。⇒ **纯一采作业（refine 关，如 ns25p4）从不写 `.pre.*`**，即使它把 `.pt` 全落对了。所以"一采验片过了 + 二采 preflight 四段全 MISS-无 `.pre.meta.json`"是**机制正常态，不是载荷写错**，别去改文本或换 seed。旧口径"index0 与单段作业永不落"是这条的特例。
  - 段缓存目录真身 = `/data/ComfyUI-0.38/output/minimax_seg_cache/<cache_name>_12`（后缀 `_12` 是导演台节点 id）。
  - 禁止的捷径：把 `.pt` 改名成 `.pre.pt` + 手写 `.pre.meta.json` 冒充缓存——未验证且污染机制账，宁可多花一发 GPU 补 first pass。
  - `.pre.meta.json` 比对的是 first-pass 指纹逐字段全等（kind/seed/cfg/sampler/shift/steps/scheduler/selflift/semantic-bridge），不等即 MISS 重采 = fail-safe，不会错用别人的 latent。
  - **`_pre` 导出片的字节数=零成本"这一发有没有重采"探针（10-27 场B 实测）**：二采第一发导出的 `seg_XXXX_pre.mp4` 若与对应一采片**字节数相同**（场B 三段 746599/544123/365577 与 rr7/rr8 一采导出全等）⇒ first pass 没被改动，只是把验过的一采补进缓存；第二发重新解码出的 `_pre` 字节数**不同**（749430/544230/365367）⇒ 那是 refine 链重解码+重编码的产物。**推论：确定性只到采样/latent 级，VAE 重解码不保证位级一致**——旧账"同载荷同 seed 是 md5 级确定"要限定为"同一 first-pass 导出之间比"，不许拿它去比跨发的 `_pre`。
  - **但同一档链路的 first pass 跨作业可以做到 md5 级全等（10-27 场D 实锤，比字节数更强的证据）**：SEG-8 二采发1 导出的 `minimax_seg_export/20261027_030750/seg_0000_pre.mp4` 与已验片的 rr11 一采导出 `20261027_022722/seg_0000.mp4` **md5 逐位相同**（`43e712b4…`）⇒ 载荷逐字一致的最好零 GPU 旁证就是"拉两发导物的 md5 对撞"。用法：装配后 `preflight` 报 HIT、落盘后再对一次 md5，两道都过才准交发2。
- **"重掷段要二采"前先想到这条（10-30 EP3 rr3 实测，归因未定，别当结论用）**：rr3 是**单段 + 摘承接（cont=0）**的一采重掷，跑完有 pid、导出片在盘，但 `minimax_seg_cache/` 下**没有**对应缓存目录 ⇒ 想 refine 它只能重采 first pass（≈7 分钟 GPU，要用户放行）。按上面 `:1326` 那条源码账（`will_refine or continuity_active or run_face_refine or selflift_enabled`）这是**可预期形态**：单段关承接的作业四个条件都不成立。反证候选：同为单段批的 probeA/probeB 却落了 `EP3_probeA_12`/`EP3_probeB_12` ⇒ 差异必在"承接/selflift/face_refine 至少一项成立与否"。**下次遇到就按这个顺序盘：① ls 缓存目录名（不要凭 tier 命名推定）；② 读那发载荷的 continuity 三键与 selflift/face_refine 开关；③ 再决定是重采还是晋升。禁止把"单段批不写缓存"写成定论。**
- **装配脚本的参数白闸（10-27 两次误跑之后落的规矩）**：`build_director.mjs` 一类的装配器**不认 `--help`/`-h`**，打错开关会被静默忽略并按默认档（EP1/8 步/随机 seed）跑一次全量装配 ⇒ 覆盖历史提交体 JSON + 往 `runs.json` 追加假台账。落地做法（已在剧里实例化）：脚本开头建 `KNOWN_FLAGS` 白名单，未登记开关直接 `✗ 未登记的开关 "…"` + `exit 1`，`--help` 打用法 exit 0；事故后用**fail-closed 弹出脚本**（先算"前 N-1 条 sha256 必须等于旧指纹"+条数+末条三条件都过才 `pop()`，写回后读回复验）。**主动查账口径**：台账末条的 `tier/file` 与本次意图不符即误跑。
- **`--verify` 也必须带 `--ep=<N>`（10-27 二次踩坑）**：不带就默认装 EP1，报"`--segs` 里没有这几段"像参数错，实际装错了集。同类坑：`check.mjs` 漏 `--ep1=shots/EP<N>.json` 会让载荷用旧文本 ⇒ **装配后先对 `runs.json` 的 `payload_sha256`，hash 没变就是文本没进去，零 GPU 当场抓住，省一整发。**
- `preflight_refine_cache.py` **只能在 KS 跑**（要 import 插件）：`scp 载荷 → ssh KS 'python3 /data/build/preflight_refine_cache.py <wf.json> <cache_name>'`；本机跑静默无输出，别当"没有 MISS"。

## 画面内原生文字：毁字机制与交付路线（10-27 EP2 场A/场B 两轮实测，同一天订正两次）

场A（SEG-1/2/2B/3）跑通一场：`/data/build/ep2_sceneA/ep2_sceneA_v2.mp4`，1376×768、886 帧、36.92s——其中文字段走像素超分、其余走二采，混路线拼片画幅一致（**这一版是"latent_upscale 毁字"当口的产物，10-27 晚改定档后新批次不再混路线**）。

**三条机制账（每条都有同帧像素对照为证）**

- **① 一采画幅（864×480）上模型原生生成的画面内文字完全正确。** SEG-1 系统弹窗两行各 6 字（"该注释已留档"／"变更请提工单"）在 t=7.2s 与 t=8.8s 两个时刻逐字可辨、跨帧稳定；代码注释 `// 别动，动了崩` 也对。可用的像素预算账：**卡宽约 245px、每行 6 字 ≈ 41px/字**。量这个预算要**肉眼裁图定卡区坐标**——`measure_card_budget.py` 那套 cv2 自动找卡**已判废**（找不到合格连通块会退化成投影法命中亮窗，数值不可信），故未收进 skill scripts/。
- **② `mode=latent_upscale` 会毁掉这些字。** 源码 `/model/ComfyUI/custom_nodes` 内 h3_director 插件 `refine_sampling.py:1061`：`if mode == "latent_upscale": return work`——**只放大、不重新采样**。损伤不来自重采样，而来自 `_apply_h3_latent_upscale`（学习式 H3 latent 放大 + VAE 解码）：**把 3px 宽的笔画拉成竖条、字形直接塌**。同一帧一采/二采像素对照已坐实（一采帧清楚、二采同帧糊字）。⇒ **"二采更清晰"这个直觉对织物/边缘成立**（SEG-3 对照 s3_A vs s3_B 确实二采更细），**但对画面内原生文字在 latent_upscale 档是反向的**。
- **②b 同日反向账（决定性一条）：`mode=upscale` @1.0MP 逐字保住。** SEG-5 卡面（"该注释已留档"等）走 upscale 档二采后，18× 放大裁图**逐帧点验 24/24 全对**，与一采同帧并排比不丢笔画（`scripts/sr_route_compare.py` 出并排裁图）。⇒ 毁字只属于 `latent_upscale` 那一档，**不是"二采"这件事**；文字段不必再绕道，与非文字段同走 upscale。**代价：upscale 档重采样，1.5MP 必崩、承接段必 OOM**（见上节两条死线），跑法=先单段探针再整批。**10-27 深夜再订正：这句只对"字会不会糊"成立，不对"这一档能不能稳定出片"成立——见 ②c/②d，EP2 最终整档撤回。**
- **②c upscale@1.0MP 失守形态一：缓存张量退化（SEG-7，rr16，10-27 深夜）。** 现象是产物**近乎静帧**：逐帧灰度标准差 p50 = **9.70**（同段一采 = **59.25**），从 f236 起连续 **106 帧 std=0**（真·冻结帧）；与一采同帧像素相关 **−0.017…0.017**（rr3 同链路曾达 **0.982–0.987**）⇒ 不是"变糊"，是内容被换成了另一个东西。排查侧先排除了自己的码：NaN/Inf = 0（不是数值炸），`.pre.` 指纹 HIT 且 `_pre` 导出与一采 md5 全等（first pass 没被改动）⇒ 失守发生在 refine 重采样那一步本身。**尺子账**：这条只能靠"逐帧 std 分布 + 与一采相关"两把一起看；拉普拉斯锐度、黑帧扫描都会判它"正常"。**10-27 深夜补一句**：②c 与 ②d 同发同档（无 LoRA + 3 步短 sigma），不能排除是同一根因的两种表现（欠采样塌成静帧 vs 抖成彩噪）；bf16+8 步探针回来前，别把 ②c 单独记成"缓存退化"这种机制结论。
- **②d upscale@1.0MP 失守形态二：满屏彩噪 + 逐帧沸腾（SEG-8，rr16，同发）= 我自己改档改出来的，不是模型随机（10-27 深夜订正）。** 数值账：本片颗粒度 grain **1.72–1.80**（同段 `_pre.mp4` = **0.26**），帧间 lag1 相关 **0.45 → 8.96**（越大越沸腾），243 帧中 **74 帧 >8** 且呈 **4/17 帧周期**（不是随机噪声，是采样网格在抖）。**真因**：这一发把 4 步 Turbo LoRA 摘了（`--reflora=off`）却仍用 `beta/3步/denoise0.2` ⇒ 正命中插件 `refine_sampling.py:1083` 的自带告警条件 **`refine_model is not model and sigma_steps <= 4`**（原文："Refine sigma pass is short. A custom refine_model without Turbo can look like noise…"），而 build_director 的自检文案里**早就写了这条预警**（"真发噪就把步数/调度当变量补回"）却没执行。**⇒ 二采无 Turbo LoRA 时 refine 步数必须 >4（8 步起）**；官方示例 `minimax_h3_director_二采_加速.json` 的配方本来就是 w4a8 + 4step Turbo LoRA + beta/3/0.2 配套出现，摘 LoRA 不动步数=拆官方配方的一半还指望它跑通。
- **执行口径（10-27 深夜订正版）**：**先排除自己改档的变量，再谈"能力边界"**——同一档同一载荷坏一发就退像素 SR（`sr_segment.py`）不再赌第二掷，这条只对"配方完整"的发成立；若这一发是我改过档（摘 LoRA/换步数/换模型）后第一次跑，**失守先按"改档改错"归因**，补回配方（步数 >4）再判。EP2 全片 v8 据此定为：**11 段一律 一采 ns25p4 + 像素 SR 到 1376×768**（非文字段也不走二采）；bf16 无 LoRA 档作为 10-28 新变量单段重测。
- **③ 锐度尺子（拉普拉斯方差）量不出"字形错"。** 上一版用"最佳帧与中位同档 ⇒ 不是 refine 退化"这条推理链**作废**——糊掉的字照样可以有高方差。文字镜头生死判定必须肉眼逐字验，锐度只当辅助（详见 04-qc）。

**由此定下的交付路线（10-27 晚定版）**

- **首选（10-27 深夜 EP2 v8 定版）：全段 一采 + `scripts/sr_segment.py` 像素 SR 到 1376×768**——理由不是画质，是**稳定性**：upscale@1.0MP 逐字能保住（②b），但同一批里 ②c/②d 两种失守形态各吃掉一段，而像素 SR 链是确定性的（一采验过什么就交付什么）。验片仍对带字帧**逐字肉眼点验**（不止一帧，取两个以上时刻）。
- **`--refmode=upscale` @1.0MP 降为"画质上限探针"**：只在需要 finer texture、且该段能接受"坏一发即退档"时用；**文字段与非文字段同档这个 10-27 晚结论继续成立**，成立的是档位选择，不是"必须走二采"。
- **兜底（现已升为首选）：`scripts/sr_segment.py`**——一采 mp4 → ffmpeg 解帧 → spandrel RealESRGAN x2 → lanczos 收到目标画布 1376×768 → ffmpeg 回编；模型 `/model/ComfyUI/models/upscale_models/RealESRGAN_x2plus.pth`，解释器 `/data/venv038/bin/python`，回编 `-c:v libx264 -crf 14`，**实测 0.7s/帧**（294 帧 = 3m24s）。自带 fail-closed 三闸：帧数==输入、画布精确等于目标、输出必有音频流。**但它的音频侧整体不可信**（见 05-post 的 `_full` 重挂规矩）。
- **禁：`--refmode=latent_upscale` 用于任何带观众必读字的段**（它只当低预算预览档）。
- **音频账（硬坑）**：像素超分段回编**必须 `-c:a copy`**——写 `-c:a aac -ar 48000` 会把 12.25s 的音轨**静默截成 9.429s**，不报错不报警。
- **拼片账（硬坑）**：concat 清单写在 `/tmp` 时，清单里的 `file '...'` **必须给绝对路径**——相对路径按清单所在目录解析，报 `Impossible to open` 并让 `assemble_scene.sh` 的帧闸 fail-closed 直接退出。

**归因顺序（10-27 订正，覆盖旧"验片见错字即改措辞重掷"）**

验片发现错字/缺笔，**第一步回查一采同帧**，再决定动什么：

- 一采对、二采错 ⇒ **路线/档位问题**：核对这发用的 mode（`latent_upscale` 就是会毁字），换 `upscale` 重交二采，**不改措辞、不重掷一采**（重掷只会把本来对的字重新赌一遍）。
- 一采就错 ⇒ 才是措辞问题：按出字三件套（单行 ≤9 字+载体画幅+唯独该句锐利）改词，重掷本段。

## 提交

- 装配：`shots/check.mjs` 从 EP<N>.json 生成段级提交 JSON（如 `H3一采_EP<N>_..._8步0.7MP.json`）。
- 提交体必须带 `BDGROUP` + `COMFY_DYNAMICCOMBO_V3`，否则 400 或跑完 SaveVideo 崩。
- 真实 input 目录=/data/ComfyUI-0.38/input；参考图先上传并两端 md5 对齐。
- **公共参考图（10-24 用户口径）**：批内每一段在同一槽位都是同一张图（定妆卡/场景图）⇒ 挪进 `timeline.global.refs`（导演台"公共参数/公共参考图片"），素材组不再逐段重复贴。机制：插件 `plan.py merge_indexed_refs` 按 index 槽位合并、同槽冲突组内优先、仅 r2v+commonEnabled 生效；段内剩余 refs 保持原 index 不重排，`<图片N>` 编号不变。build_director 的 --verify 有等价闸：合并后逐段还原必须==旧直填。
- **参考图尺寸 refImageSize（10-31 订正版，语义见下面"身份挂卡剂量档"）**：段级/output 只认 `match|1024|1280|1536|max`（写 2048 会被打回 match）。match=**面积预算=生成画幅面积**（与长宽比无关，4K 源细节白给）；max=**短边封顶 2048、只降不升**且**全局生效**（连场景 ref 一起顶，有 OOM 上限）。build_director 默认 match（与 rr1–rr6 已验载荷一致），rr7 起单变量探针。
- 多候选=多 job 各给 seed（batch>1 同 seed 出重图）。
- 40113 判活：`lsof -t -i:PORT -sTCP:LISTEN`（KS 无 ss/netstat）；GPU 空载 1MiB=队列没了。服务会中途挂，起不了只能等平台——提交脚本要能断点续交。
- **二采出场闸（UI-R5，10-27）**：`build_director.mjs` 在 `T.refine` 档读 `shots/verdicts.json` 的 `ep<N>.<SEG>.first_pass.status`，非 `passed` 即拒装；`--verify` 只读不拦；放行唯一入口 `--override-verdict=<原因>`（原因原样落进新行 `verdict_gate`）。**判定权归用户**：agent 自己验片得到的"通过"不许写回 `first_pass.status`（写了=替他拍板，且下批假绿），保持"待审"并把证据写 note。台账侧的 `qc=passed` 与本闸**分账**——runs.json 过了不代表 verdicts 过了。
- **寻址账（拉片/回填都会踩）**：产物按 `minimax_seg_export/<UTC时间串>/seg_XXXX.mp4` 落盘，XXXX=**index**（不是段号，`Segment %s` 日志打印 index+1）；同一档 refine 还会并排落 `seg_XXXX_pre.mp4`=插件为重解码 first pass 而导的片，**与 refine 严格成对**，别拿它当二采产物验片。`--record-pid` 必配 `--file=`（回填取"最后一条匹配该文件"，与旧条目同名时命中新行）；`--qc/--accept` 缺 `--file` 回填最近一条。
- **upscale 档跑法（定档后新增的规矩）**：先**单段探针**跑通（含服务判活 + `oom_kill` 增量）再整批交，别拿四段批当探针；批次结构一旦验过就不许缩水（子集载荷必 MISS + prune 掉别的段缓存）。

## 段缓存与确定性（排查前先读）

- seed 是尺子：同载荷换 cache_name 仍同一片（PSNR 51dB）；确定性 md5 级、与段号/起点无关。**"没改词的段坏了"不可能自发发生**——只能动 seed/文本/承接。
- 某段反复塌而文本自证未变=它 pin 的上一段尾巴灌进来的（SEG-2B 鼻血+假水印案）⇒ 摘承接即修，零改词。
- 看 mtime 前先确认缓存目录不是 `cp -a` 复制来的（r15 事故：里面文件真身是 r14）。
- 探针必用整片六段结构交：segment_count<2 时 plan 的 continuity 被强制 False ⇒ 子集载荷与多段跑写的缓存永不匹配，且跑完会 `Segment cache pruned N stale file(s)` 删掉别的段（实测白丢约 25 GPU 分钟）。
- `Segment %s` 日志打印的是 index+1，别当段号。

## 文字细节/UI 特写的模型原生生成（10-25 用户裁决路线 · 调研已对账官方文档与社区）

裁决#2/#3 生效后，屏幕文字/手机内容改走模型原生生成。调研结论（ComfyUI 官方 H3 教程 + 官方模板工作流 + 社区调参档，10-25 复核）：

- **调度器/采样器就是导演台的两个 widget**（`MiniMaxH3Director.sampler` 23 项、`.scheduler` 9 项：simple/sgm_uniform/karras/exponential/ddim_uniform/beta/normal/linear_quadratic/kl_optimal）。我们一采现档=**res_multistep + simple**（与 ComfyUI 官方模板逐字一致：官方默认 shift 12、20 步不加速）；二采 Refine 节点=euler；基准图 33 号 BasicScheduler=beta/3 步/0.2（社区二采档，已永久绕过）。
- **官方口径三条关键账**（docs.comfy.org MiniMax H3 教程）：① H3 支持"准确文本渲染"，但 **INT8 attention 可能导致屏幕文字损坏**——我们 int8_convrot UNET 上文字特写塌掉的第一嫌疑人是量化注意力，不是采样档；② **参考要贴紧时关 Turbo 或提到 25 步**；③ 4 步 Turbo 文件可跑 6–8 步、强度约 0.8。官方模板档=T2V/I2V 8 步 Turbo、R2V 4 步。
- **社区档与官方有分歧（都未在我们盘上实测）**：LightX2V 官方 ref2v Turbo 示例=euler+simple@4 步；CSDN 调参指南称"t2v/i2v 用 res_multistep+simple，**ref2v 换 beta/normal**"。⇒ 采样档对文字特写的影响要当**待验变量**，不预设谁对。
- 与本项目机制账对账（模型认图不认文字）：**要让屏幕上出现正确文字，把载有目标文字的图当参考图喂**（r2v + `--refsize=max` + retention 写 fully_copy 钉屏幕区域），文字形状走图像通道而非语言通道。与 #96/#97（4K 参考图+refsize=max 探针）同一发 GPU。
- **`--refsize=max` + 4K 参考＝判弃用（10-27 SEG-4 单变量对照，三条实测）**：同 seed 同文本只换参考尺寸，A=match / B=max，量出 ① meanDiff 5.42–14.96（确实换了片，方向闸过）② 中央半区梯度锐度 +2.8–6.6%（略清）③ **但播报窗（1.35–1.95s）内 A 八帧全闭唇、B 张口露齿——把已验过的 P0 锚点打回去了**。⇒ 判词：**换参考尺寸=换一次掷**，不是免费的清晰度；它同时改了 conditioning，唇动/构图/人数全部重赌。**定档维持 match**，谁要用 max 必须按下面三件套重做一遍验收。
- **单变量探针三件套（任何"换一个参数试试"都按这个判，缺一不判）**：① **方向闸**——同 seed 同文本只动这一维 ⇒ 产物必须逐像素不同（全图 meanDiff，太小=参数根本没进模型，别急着判效果）；② **目标维度尺子**——量你想改的那一维（清晰度用中央半区梯度、文字用 18× 裁图肉眼逐字）；③ **本段已过关的 P0 锚点有没有回退**——唇闭合/痣位/人数/载体形态逐条对照旧帧。只过①②就上岗=拿新病换旧病（上面 B 版就是这么被判弃用的）。
- **探针序 P1–P4 已作废（10-26 用户裁决）**：钢笔写字成片全净证明出字失败归措辞、不归采样档，文字镜头不再等探针。**10-27 EP2 场A 新增硬账（rr5e/rr5f）**：只限字数不给画幅照样塌——SEG-1 弹窗按旧口径"一行 ≤15 字"写，15 字仍糊成墨块；改**两行各 6 字 + 明写卡片约占屏面宽一半**才是可辨形态。⇒ 出字条件三件套=**单行 ≤9 字（超过必拆行）+ 载体画幅（卡片占屏宽比例/位置）+ 唯独该句锐利、其余 UI 发虚**，三条在同一句里都要写，缺一即塌。**10-27 再订正：这里验的都是"一采帧"上的字（一采原生即正确，见"毁字机制与交付路线"节）；成片错字不许直接归措辞，必先回查一采同帧。**
- 图层例外不变：整图成画的卡（剧名/封面标题类）仍走图层。

## 串行验收、分段导出与链深熔断（10-25 用户硬规矩 + Dramake 借鉴①②落地）

- **分段导出（EP2 起必带）**：`build_director.mjs --export=segments` ⇒ `timeline.output.exportMode='segments'`（插件 plan.py:670；executor_core 每段跑成功立刻 flush `seg_XXXX.mp4`，崩了不白烧已过的段）。EP1 存量载荷（exportMode=all）不动；`--verify` 有 exportMode 对账闸（方向已验：错参必红）。
- **串行验收闸（用户 10-25 硬规矩）**：多段作业一段一验——上一段出片、验片、`--qc=passed` 落账之后，才准提交下一段；**开承接的段尤其如此**：段 N+1 pin 的必须是段 N 的已验收母版，不是没验过的 take。机制约束别硬绕：`segment_count<2` 时插件强制关 continuity（plan.py），"单交段 N+1"根本没有承接——正确节奏=整片递增批次（同一 cache，已过段 HIT 复用不重烧）或按换场分批，每批跑完立刻分段导出+验片+回填，再交下一批。
- **链深熔断（借鉴①）**：`--chain=N`——从母版重开=0，沿承接续写一手=+1，落 runs.json `chain` 字段。**开承接且 chain>=3 ⇒ 构建直接拒交**；chain=2 给预警。屏幕上见任何身份/服装/材质漂移，别看计数，直接回母版重开（回锚后"漂移真止住没有"归眼）。方向用例已验（零 GPU）：chain=3+承接=红拦、chain=2+承接=黄过、chain=5 不开承接=绿不拦。
- **三账分记（借鉴②，准备工作已就位）**：runs.json 每条新记录带 `qc_status`（待验/passed/failed/弃用）+`accepted_ranges`（本跑真正可用的秒区间，如 `1.2-4.8,9-11.5`，可空）；回填 `node shots/build_director.mjs --qc=passed --accept=... [--file=名]`（缺 file 回填最近一条）。fail-closed：区间语法烂或超出本跑总时长直接拒。"验片技术通过"≠"整段入片"——passed 不填 accept 会出提醒。EP2 起后期定位表引 accepted_ranges，不许写整段。
- **回填闸的"本跑总时长"账（10-27 订正）**：runs.json 的 `segs[].dur` 是**一位小数取整值**（场A 四段取整合计 36.00s），真实长度要按 `total_frames/fps` 算（886/24=**36.92s**）。只读取整秒会把 `--accept=0-36.92` 这种合法区间误判超界直接拒收 ⇒ `build_director.mjs` 已订正为**两账取大者**（`Math.max(Σ segs[].dur, total_frames/fps)`）当尺子。定位表与字幕窗同样引实测帧/实测秒，不收取整值。
- 验证脚手架：`D:\comfyui\_gate_test\`（隔离 fixture，两段小 EP1.json+payload 副本，零 GPU 跑方向用例；不碰真台账与 EP1 载荷）。

## 承接机制账（10-25 对插件源码核过：h3_director/director/h3_motion_context.py + segment_continuity.py）

- **开闸三条件**（is_continuity_active）：plan 开 continuity 且 segment_count>=2 且 seg.index>0 且本段 continuityFromPrev。段 0 恒不 pin。
- **guide 模式（我们用的档）到底怎么"引导"**：上一段跑完，它的 AV latent（视频+音频）留在内存工作集；下一段开始采样前，`apply_motion_context` 把上一段**片尾按官方网格截窗**（overlap snap 到 5/22/39/56，基线 22 帧；网格 VIDEO_RUN_GRID 124/107/…/22/5/1），逐块 VAE latent 化后作为 **`minimax_keyframes` 挂进 positive conditioning，resolved_frame_index=0**——机制语义="上一段的尾巴=本段的第一帧"，不是把视频喂回去、更不是靠提示词复述前情。音频同步：截上一段尾音（官方例频 24 帧窗）作 `minimax_refs` 的 audio 参考挂进去，底噪与说话状态延续到本段。
- **解码与导出**：pinned 头在解码后被 `trim_context_prefix` 裁掉；我们实测"承接段头 12 帧是溶解"的来源是 `CONTINUITY_EXPORT_GRADE_FRAMES=12` 的导出调色（向上一段尾的低频 grade，权重 0.70）——所以剪辑层固定剪 12 帧，二采 OOM 的死点也在这一步（`export opening grade 12f`）。
- **continue 模式（引导+重绘）**：`continuityRedraw`（0.1）只在这档生效，是 latent 级续采样；guide 档里该字段被忽略。我们用 guide。
- 承接是全链**唯一**的段间记忆通道，也是**唯一**的漂移传导通道——链深熔断因此长在这条线上。
- **段间清除显存（`clear_vram_between_segments`，我们载荷常开 w[21]=true）的实际影响**：每个段边界做 gc + `unload_all_models()`（把模型权重整个卸出显存）+ 清 ComfyUI 死模型槽与 prefetch 队列 + `soft_empty_cache()`（vram_cleanup.py）；单段作业与最后一段不清（官方单段保留模型）。代价=下一段要把 21GB 级 int8 权重重新 offload 进显存，每段起步多花时间；收益=段界显存归零，防多段连跑的峰值叠加与碎片——49GB 贴边卡上六段连过靠的就是它，**保持开**。它**不影响承接**：段缓存落盘与分段导出都在清理之前完成，承接源是内存里的 AV latent 工作集+磁盘段缓存，与显存卸载无关。别与 `clear_vram_before_refine` 混（那是二采开跑前卸一采模型，不开必爆 49GB；二采永久绕过，该闸闲置）。

## 单变量重掷的安全姿势（10-27 EP2 场B SEG-5 rr9 实测账）

一处文本概念要重掷，而**同批其他段已经验收过**时，按这五步做，保证只烧那一发 GPU、别的段血统不动：

1. **只改一个概念**，用 fail-closed 补丁脚本落段表（`shots/patch_*.mjs` 套路：命中次数≠1 即 exit 1，写后读回"新串命中 N/总数、旧串残留 0"，再 `JSON.parse` 自检）。rr9 的唯一变量=字体描述（黑体粗字＋笔画内芯填实＋部件之间留白缝＋高对比），七处同步（cn/en 各三处+台账注）。
2. **`check.mjs --only=SEG-5` 全闸过**再装配。
3. **seed 钉回上一发、cache 名钉回上一发**（rr9 用 seed 20261027、cache 仍写 `..._rr7`）⇒ 其余段载荷指纹逐字节不变 ⇒ `preflight_refine_cache.py` 报 HIT，不触发 `Segment cache pruned`，已验收的二采缓存不被污染。
4. **`set_run_selection.mjs` 只点名该 index**（rr9=index2）⇒ 导出目录只落 `seg_0002.mp4`，不重出别的段。
5. **payload 指纹变了才提交**：比对 `runs.json.payload_sha256`（rr8 `b4d6d5d0b59ac339` → rr9 `4d69bea4f1fac5a2`）。这条尺子专治"改了文本其实没进载荷"——指纹没变就是白跑一发。

- **`build_director.mjs` 没有 `--help`（10-27 事故账）**：未知参数不会报错，脚本**按默认值真跑一次全量装配**——实测覆盖掉一份一次性 EP1 提交体 JSON（无版本库可回滚），并往 runs.json **追加一条假台账**。查参数一律用 `grep -o "\-\-[a-zA-Z_]*" shots/build_director.mjs | sort -u`。误跑后的补救=写 fail-closed 小脚本核对 `run_tag`+`seed` 再 `pop` 掉那一条，别手删。
- **`--verify` 只读不写（10-27 硬账）**：带 `--verify` 的命令是"把已生成的 JSON 读回来对账"，**不会重写**。改了 `--nocont`/`--cache`/`--rev` 之后必须先**不带 `--verify` 跑一次装配**，再跑自检串（构建输出最后一行就是它），否则会看到"cache_name … ≠ …"这种"新参数没落地"的假对账。
- **`--qc=` 回填的是"该文件最近一条"（10-27 记账坑）**：判词还没落就先为同一份 JSON 装配了新一发（build 会追加台账条目）⇒ `--qc` 会把**上一发的判词写到还没跑的那一发上**。规矩：**验片判词先落，再装配下一发**；已经踩了就写 fail-closed 订正脚本（按 `run_tag` 定位、命中数≠1 即 exit 1、写后读回两条状态）。
- **段缓存 prune 的真实作用域（10-27 对插件源码核过 `director/segment_cache.py:prune_segment_cache`）**：prune 只在**本 job 的 cache 目录**内删（`resolve_segment_cache_key(cache_name,node_id)`：`cache_name` 非空就按它开目录，空才退回节点 id），且只删**索引不在本 plan timeline** 的 `seg_XXXX.*`。推论：①跨 `cache_name` 的批次互不误删——10-23 那次"删掉 seg_0003/4/5"是**同 cache 名的整批/子批撞车**，不是全局扫；②单段重掷换新 `cache_name` 对别的批次绝对安全（代价=这一发重新采一采，本来也要重采）；③"cache 名钉回上一发"只在**其他段还要复用缓存**时才必要。
- **方位词必须换数字量（10-27 EP2 场C rr1 验片账）**："他在画面左三分之一""比前景那人小一档""身后约两步"三条方位措辞在 rr1 里被整体失守（两人贴边被裁、纵深那人跑到前景且比主角大）。rr10 的写法=**入画完整度＋身高占画高的分数＋留空比例**（"从帽顶到鞋底整条身形都在画框内、头顶与画框顶缘之间留约画高十分之一的空、画面左右缘落在身外空地上""主角占画高约四分之三、新人占约四分之一"），并在 summary/subject_definitions/detailed_description 三处各写一遍。
- **动作瞬间要重述静止锚点（同上 F-3）**：面板在定义段与保留段都写了，唯独变色那一拍的行没写"面板保持原样、只有圆区变色"⇒f80 那拍白色方形感应面板被替换。规律同 EP1"锚点须覆盖每镜入画部位"：**外观锚点必须覆盖它被动作触及的那一拍**。
- **音效账核"缺没缺"只看有无，不做补轨（10-28 夜末铁律 22（原编号 20）订正本条）**：探针=16kHz 两声道均值、0.01s **峰值包络**窗（禁 RMS——4–10ms 单击会被 RMS 窗数成 2 发，见 05-post-delivery）、打印设计窗 max 与全片峰值比＋逐 0.1s 包络（`shots/probe_segC_audio.py`）。rr1 实测：通过音 5.90s=全片峰值 0.0284 准点在、全静窗静对了、**唯独 3.2s 两声拒绝音只有底噪 1.9 倍**=整段没生成。尺子自证靠同片正样本（5.90s 检出、5.00s 小峰检出）。**处置=不重掷、不补轨，只登记进交付四件套的"他成片完成后手动加"清单**（旧写法"后期补 foley"已作废；音件一律写进 `overall_soundscape`/`non_diegetic_music`，规矩见铁律 20：每段 ≤2 音件、每音件只一次事件、只写声源与材质）。

- **参考音频绑物体也压不住口型——正解是"出无台词版"（10-27 EP2 场D SEG-8 实测，机制级）**：`<Audio 1>` 按官方挂法绑在**物体**（`<Subject 2>` 手机听筒缝）、并在 summary/定义段/DD 三处写"双唇抿平、上下唇缝合成一条闭合的线"，模型仍把画面里**唯一那张脸**当说话人：唇动尺子量出张口连续段 **1.88–6.60s**（设计 2.00–4.00s 全程抿唇），ASR 量出台词落在 **0.08–3.16s**（设计 2.00–4.00s，提前 1.9s），且这条音轨逐声道峰值 **0.997 顶满=削波**、三记提示音缺两记 ⇒ 整条音轨不可用。结论：**"参考音频→口型条件"这条链不是措辞能约束的**，EP1 的兜底是"带音频的镜头与露脸镜头拆成两段"；更省的一档=**本段直接出无台词版**（`ref_audios=[]`、`dialogue=[]`），**台词**后期补轨（P 类）；**音件不补轨**，缺失只登记给他成片后手动加（铁律 20）。省一发 GPU，且不引段表结构级联（铁律 9）。判据要提前写进段表 `human`：本项目自订"这一镜若开口=整段判废"，验片时才有得判。
- **摘音频这类"结构性删条目"用 JSON 级改写，别用字符串替换（10-27 实测幂等）**：`JSON.stringify(JSON.parse(raw),null,2)+'\n'` 与磁盘 `EP2.json` 逐行 0 差异 ⇒ 数组 `splice`、把 `ref_audios`/`dialogue` 清空、`subject_definitions` 与 `retention_analysis` 中英各删同一条，都是安全的。姿势照 fail-closed 补丁套路：**改前断言**（该段 `ref_audios` 必须等于那一条 A04）＋**读回断言**＋**其余段逐字段与改前全等**（rr11 的 `shots/patch_seg8_noaudio.mjs` 共 18 条）。注意别写"全文件某标签计数少 N"这种猜数断言——台账类字段（risk/director）会自己引用它，计数会因你的改写方向而不确定。
- **删掉 `<Audio>` 必回头改 summary 前缀标签（10-27 闸真拦下的一条）**：`check.mjs` 报 `✗ SEG-8：summary 写了 audio 关系，段里却没有任何 <Audio>` ⇒ `[参考生成+音色参照]`／`[reference generation + audio reference]` 要各退成 `[参考生成]`／`[reference generation]`。规律：**参考关系写在标签里也是引用面**，摘槽位时把标签、DD、soundscape、risk/human 一次扫干净。
- **`overall_soundscape` 摘音件后改成"正向封闭清单"**：写成"本段声件只有四处：……"（SEG-2B 同款句式），既符合"正向提示词只写正向"，又顺手把模型爱即兴加的人声/音乐关在清单外。
- **单段重掷换新 cache 名的另一个理由（10-27 补）**：同批还有作业在跑时，换新 `cache_name` 才不会被这一发的 prune 打到——见上条 prune 作用域。rr11 用 `ep2_seg8_ns25p4step_c22cr_noaud_rr11`，场C 的 rr10 正在跑同一 tier。
- **`--record-pid` 必须配 `--file=`（10-27 硬账）**：单独用会被拒（不许默认回填"最近一条"）；`--verify` 也一样要带 `--ep=<N>`，否则去找 EP1 的文件名报 ENOENT。
  - **10-30 订正（我自己又踩）：`--verify` 根本不读 `--file`。** `--file` 只服务 `--record-pid` / `--qc` / `--accept` 三条台账回填；`--verify` 走的是"按 `--tier/--ep/--segs/--cont/--contmode/--nocont/--rev/--cache/--export` **重算**文件名再读回来"。所以 verify 要把当初装配的**全部旗标原样重给一遍**（只给 `--file=` 会报 ENOENT 指向 EP1 的默认档名，看着像文件丢了，其实是档没对上）。
  - **`run_tag` 与 `cache` 可以不同名（大小写差），别当成 bug**：`run_tag` 由段键原样生成（`ep3_seg5B_…`），若提交时显式给过 `--cache=ep3_seg5b_…`（小写），盘上 `cache_name` 就是小写 ⇒ verify 不带同一个 `--cache=` 会假报 `cache_name … ≠ …`。判"是不是同一发"看 `payload_sha256` 与 prompt 字节数，别看标签大小写。
  - **零 GPU 的"改元数据不动指纹"自证**：改完 `risk`/`human`/`beat` 这类非提示词字段，verify 每段仍报"prompt …B 与载荷逐字节一致"⇒ 证明一采指纹没变、零重采成本；任何一段报 `≠≠≠` 就是正文被带进去了，必须重掷才能用新档。
  - **交 GPU 前的三查（10-30 场B 定版流程）**：① verify 全绿；② 逐张参考图 `GET /api/view?filename=<远端名>&type=input` 必须 200（装配器只保证名字对，不保证 KS 上有）；③ `GET /api/queue` 空 + `nvidia-smi` 利用率 0% 才交（别人在用 GPU 时先请示，10-25 起规矩）。
- **"偏离设计"分两种，别一律判负（10-27 SEG-9）**：设计写"固定机位、5.2s 只抬高两厘米"，模型在 2.9→3.4s 就推成手机大特写——**这条推镜正好给了画面内三行字可读面积**，判"有利偏离、接受"，并把口径改法留给后续集（要推就明写"镜头由中景缓推到特写"，别让模型自己决定推）。反例同批：气泡底色我写"白底"、模型给微信绿——符合真实软件惯例，接受。**判"要不要重掷"问的是"这个偏离伤不伤叙事与可读性"，不是"和文本一不一样"。**

## 出场闸

- `shots/preflight_refine_cache.py`：零 GPU 逐段报 HIT/MISS。MISS 分两种：差 continuity_from_prev 若是我故意摘的 pin=这就是修法，别改回；非故意的才是载荷写错。
- 提交后按"阶段→路径→现状"更新工作痕迹地图，给实测耗时与绝对 ETA。

## 身份挂卡剂量档（10-31 归因定版，EP4 起生效；尺子与判词见 04-qc）

一句话：**病根不是卡画得好不好，也不是提示词措辞，而是"卡的可用剂量"。**现役 1920 五视图卡在默认 `ref_max_size=864` 下，脸到模型手里只有 141–175px；换"头部特写卡"+ 抬到 1536 ⇒ 身份余弦 0.487→0.657（A02）、0.295→0.531（A04），归属 100% 仍是本人。

- **造卡=零生成，不重抽卡**：`shots/face_headcrop.py` 从已锁定的 4K 母卡（或本地头肩区高清图）裁方形头部特写，`SaveImage` 撞名递增⇒文件名从 history 取；同名卡永不覆盖。**判废账要记住**：`cards/A01B_34.png` 全卡只检出 1 脸且 yaw=0.69（无正脸），当不了身份源——**头特写卡必须是正脸**（yaw≤0.10 实测派生卡 0.00–0.03）。
- **入库前先自证身份没漂（不能省）**：派生卡跑 `face_idtest.py`，口径 **det 640**（方形卡用 1280 会 5/5 全瞎），要求 rank-1=本人 100% + 对卡余弦高（实测五张派生卡 219–417）。五视卡本身也要过一遍当对照。
- **挂法两档**：段级 `timeline_data.refImageSize=1536`（实验档，净涨最大）或节点 widget `ref_max_size`（交付默认 864）。**头特写卡 @1536 是现行最优组合**；"五视卡+头特写卡双图 @match"次之（0.63–0.87 但抖动大）。改档只动参考图与这两个键⇒**不进一采指纹的只有 refine 旋钮，prompt/refs/画幅都进指纹**，所以换挂卡=重掷（单段 1536@192 帧实测 10–16 分钟 GPU）。
- **`refImageSize` 三档真实语义（10-31 源码逐字，别再当"分辨率"猜）**：合法值**只有** `match / 1024 / 1280 / 1536 / max`（`director/plan.py: normalize_ref_image_size` 把其它值**打回 match** ⇒ 写 2048 是无效的）。`match`=**面积预算=生成画幅面积**（`scale=min(1, sqrt(W·H/w·h))`，`comfy_extras/nodes_minimax_h3.py:211-232`，**与卡的长宽比无关**）；`max`=**短边封顶 2048、只降不升**（`scale=min(1, 2048/min(w,h))`）；`1024/1280/1536` 是插件侧先按**长边**封顶（`lib/image_prep.py:85 fit_long_edge`，snap 32）再走官方档（`director/executor_core.py:288-297`：只有这三档调 `limit_ref_image_dict`，**`max` 完全跳过插件缩放**）。三条推论都有实测：① **把卡升 4K 在 match 下对脸剂量完全无效**（76→76 px，进模型都是 864×480；升 4K 只对文字/道具细节可读性有用，另一笔账）；② **短边 ≤2048 的卡 `@max` 就是原图**（1024 头卡在 1536 与 max 下逐像素同一张）⇒ 想给小卡加剂量只能抬数字档；③ **换竖版 2:3 不改剂量**（@match 78 vs 16:9 76 px）⇒ **剂量 = 档 × 脸占卡面积比，与长宽比、与母卡分辨率都无关**。
- **`@max` 是全局档，会连场景 ref 一起顶大 ⇒ 必须先做"代理图"（10-31 硬账）**：48GB 实测端点=**合计视觉 token 6549 过（11.6 分/段）/ 7701 炸**，峰值 47675/49140 MiB；炸点在 **32B int8 的 Qwen3-VL 文本编码器**（`conditioning.py:147 → clip.encode_from_tokens_scheduled`，traceback 落 `comfy/text_encoders/llama.py`），**不是 DiT 采样** ⇒ refine/tiling/chunk 旋钮一律无效，只能少喂像素。token 口径 `(W/32)×(H/32)`。正解=`shots/_mk_match_proxy.py` 给"不需要剂量的 ref"（场景图）**预先喂 @match 产物尺寸的文件**（短边<2048 ⇒ max 原样放行），走官方同一 `common_upscale(...,"lanczos","disabled")` 路径，于是单变量成立。⇒ **16:9 的 4K 卡在 max 下没有活路**（323 px 脸必 7296 token，预缩又退回 @1536 的 136 px）；要 ~320 px 这一剂，卡必须"短边 ≤2048 且脸占比高"（竖版 2:3 = 6144 token 刚好挤进；头特写 1024 = 1024 token，**剂量效率 318 px/MP** ≫ 竖版 50 ≈ 五视 4K 43——显存按 MP 计费，不按脸计费）。
- **口径改判（10-31 晚）：单卡优先，别默认双挂。** 双挂（五视+头特写）实测 0.606 < 单挂头特写 @1536 的 0.657 ⇒ "多挂一张"不是加剂量而是摊薄。要一张卡同时管身份与服装/体态，形状按上一条设计（短边 ≤2048、特写格占满大半画幅），不是把视图拼更多。
- **像素轴封顶在 334px，"重出更大正脸的定妆卡"这条路已实测作废（10-31 夜）**：从现役头卡 i2i 派生 1536 见方大头卡（卡侧正脸 496–504px、原生重画、卡侧 rank-1 100%），单变量探针结果 **0.630 < 头卡 @1536 的 0.658** ⇒ 对卡余弦在 0.65–0.66 见顶，母卡原生细节上限（≈170px）之上再插值买不到东西；代价还多 59% 时间/段。**EP4 起不要再为"提一致性"去放大定妆卡或抬 `max`。** 唯一实测到的收益在另一维：疤形态贴 canon（三档肉眼对照见 `一致性归因结论_v2.md` §6.5 判词二）⇒ 若用户把"锚点保真"纳入取舍，走多段成对复测再由用户拍板。
- **二采不是主犯**（对卡 −0.014/−0.030），**插件 FaceRefine 判负**（方向闸 DIFF 1.52≈噪声底，肉眼确认没重画）⇒ 别指望后处理救脸，只有重掷。
- **镜头层硬规矩（比卡更根本）**：一致性=卡的剂量 × 镜头给不给正脸。设计时每场至少给该角色 1–2 个"单人、正脸、脸占画面高 ≥1/5"的段；多人同框段不算身份账。**换卡重掷后必须重新过"这段还有没有合格正脸"**——实测 SEG-3 换卡后从 22 帧合格正脸掉到 0 帧、SEG-4 只剩 1 帧，段间成对中位仍只 0.376，光换卡观众照样看到换人。
- **验收线（建议口径，用户可改判）**：对卡余弦 ≥0.55 且不入 INTER 区间（本作 INTER 中位 0.2948、max 0.5567）；段间成对（yaw 1.20 观众口径）中位 ≥0.55、p25 ≥0.40；逐帧 top-1 归属 100%。低于线=镜头或卡的问题，回上面两步查。
