---
name: duanju-link2ks
description: 短剧「网盘链接 → KS 切片成片 → 快手发布」一条链整合 skill。给一个百度网盘分享链接(带 ?pwd=)、剧名、快手账号标识，串起 KS 上 duanju-10min 切片管线(slice.sh：下载+套娃拍平+入库+渲染+合规自检+质量分+收口报告)与本地 MatrixMedia 发布(publish_ks.js：拉成片/封面字节对账/文案解析/含AI生成内容声明/封面 3:4/变现任务默认不碰靠账号收藏带入/发布记录终态轮询)，产出可投放的浓缩剧/冲突短版/高光三版并自动发到快手短剧账号。当用户给"一部剧的链接+要求做完自动发布/发快手/用某账号发/加封面加变现任务/定时发布"时使用。与切片本体 duanju-10min、发布工具 MatrixMedia 使用说明互补：切片细节看 slice.sh 头部，发布细节看 publish_ks.js 头部，本 skill 只管把两段串成一条命令。
---

# 链接 → 切片 → 快手发布（一条链）

## Overview

两段各自已自闭环，本 skill 只做编排 + 判终态决定发不发，不重造切片/发布逻辑：

```
网盘链接?pwd=xxx ──[KS]──▶ slice.sh ──▶ 成片+封面+文案+自检+质量分 ──[本机]──▶ publish_ks.js ──▶ 快手作品
                  ① 下载+套娃拍平+入库+渲染+收口(三版实测 83~106min；--short-only 38~61min)   ② 对字节/解析/声明/封面/轮询终态（变现任务默认不碰，靠账号收藏带入）
```

一条命令（本机 Git Bash，务必后台跑，含远端阻塞等待）：

```bash
bash <发布目录>/link2ks.sh "<网盘链接?pwd=xxxx>" "<剧名>" "<快手账号标识>" [--execute] [--at "YYYY-MM-DD HH:MM:SS"] [--ver 浓缩剧|冲突短版|高光] [--short-only]
```

- 不加 `--execute` = 切片照跑，发布只走**演练**（核对全绿但不发任何东西）。
- 加 `--execute` = 切片 DONE 后**真发**（默认发浓缩剧）。
- `--ver` 选版本；`--at` 定时（见下方硬前提）。`--skip-slice` 盘上已有成片时直接进发布；`--dry-slice` 只看起跑命令。
- `--short-only`（2026-11-20）= 只做冲突短版：往远端 export `SHORT_ONLY=1`，run_all 的 ③ 规划只关高光（长版规划仍留作短版选段对账底稿）、④ 长版渲染整段跳过、④c 不产高光，省 10~15min GPU；`--ver` 留空自动取冲突短版，显式给 `--ver 浓缩剧|高光` 会被拒（exit 2）。交付面配套：无长版时 `story/文案.txt` 回退用短版文案落盘（发布腿只读这一份），三版全无成片判 FAIL。开关账见 `chk33_plan_stale.py` F7/F8。

## 出场闸（每段全过才进下一段）

| 段 | 闸 | 不过时 |
|---|---|---|
| 前置 | ssh KS 通、node 在、publish_ks.js 在 | exit 2，先起 `tunnel_ks.sh` |
| 切片 | slice.sh preflight 必需项齐 + 单实例闸（同剧 run_all 不在跑） | 起跑被拒，不并发写同名产物 |
| 切片终态 | `PIPELINE DONE` 且收口四项齐（成片/封面/文案/自检） | FAIL=exit3 / SKIP=exit4 / 超时=exit6，一律不发布 |
| 发布 | 远端成片+封面 stat 存在、封面字节对账、快手账号 loggedIn | fail-closed die，不发布 |
| 发布终态 | 退出码 0 只做初筛，**以发布记录 status=success 为准**（快手逻辑失败也会返回 0） | 见 publish_ks.js 轮询；定时任务例外（下） |

## 关键实测账（不要重新推理）

- **套娃坑已内置自愈**：BaiduPCS `--saveto` 把泛名分享(1.mp4…)当目录建，真视频躺在 `epN.mp4/1.mp4`；run_all.sh 下载段后有幂等拍平（`mv inner→epN.mp4`），ingest 才数得到集数。slice.sh 单参数且盘上有素材=按剧名续跑，不必补链接。
- **ZIP 型分享（免费漫剧打包件）不自愈，必须手工解包**（2026-11-14 两部剧实踩，同时 0 集 FAIL）：分享转存下来是**一个 .zip**，helper 与兜底段都只 `search -r ".mp4"` ⇒ zip 里的集搜不到 ⇒ `fail "下载 0 集"` 排在拍平循环**之前**，跟套娃坑一样卡在①。同日另一坑：`BaiduPCS-Go ls`/`cd` 报 **代码 -6 请重新登录**，而 `who`/`quota`/`transfer`/`meta`/`search` 全正常 ⇒ helper 的 `mkdir`+`cd /drama_<剧>_<ts>` 静默失败，转存件其实落在 CLI 的默认保存目录（`pwd` 查一下即可确认）。**修法（三步，别重跑下载）**：① `BaiduPCS-Go meta "<保存目录>/<名>.zip"` 拿准确 size/md5 ⇒ ② `BaiduPCS-Go download "<全路径>" --saveto /tmp/zips/`（**全路径**，只认文件名会静默失败）⇒ ③ KS 上 `python3 /root/duanju-10min/zip2ep.py /tmp/zips/<名>.zip <剧名>` 解成 `/tmp/drama_download/<剧名>/epN.mp4`，再 `LONG_ONLY=1 bash slice.sh '' <剧名>` 空链接续跑（盘上有素材 ⇒ ① 整段跳过，不重下网盘件）。
  - zip2ep.py 里两条别再猜的实况：**mac 打的 zip 不置 UTF-8 标志位**（zipfile 按 cp437 解码，要 `.encode('cp437').decode('utf-8')` 翻回中文）；**zip 条目顺序≠集数**（实测有剧按 3,2,5,1,4,10,11,6,9,8,7 排）⇒ 必须从文件名解析「第N集」再排序摆 epN，且逐条按 `infolist().file_size` 对字节 + 打印集号连续性清单（不连续=缺集，肉眼能看出来）。KS 上 **unzip/7z/bsdtar 全都没有**，只有 python3 ⇒ 解包只能走 zipfile 模块。
  - 跑管线期间**不要 sed/覆盖 run_all.sh**（bash 边读边执行，改正在跑的文件会打乱执行）⇒ 新能力一律落成独立脚本（zip2ep.py 就是这么加的），下载段的 zip 自愈属待办。

- **封面**：管线 package 步产 `<剧名>_<版本>_封面.png`（3:4），publish 注入后 CLI 自动转 1080x1440 并校验 src 变化；远端缺封面=中止（缩略图是点击命脉），确要不带才 `--no-cover`。
- **变现任务（原「通栏」，2026-11-13 快手改版）**：发布页那行文案已从「通栏服务」变成**作者服务 → 关联变现任务**，安装包里按 label 逐字等于「通栏服务」定位的旧补丁 100% 搜不到 ⇒ 抛「[ks]通栏任务未成功关联: 通栏服务行未渲染」并**中止整条发布**（11-13 一次 19:30 定时发布即这条害的，history status=failed）。
  - **现行默认＝不碰这一行**（publish_ks.js 已把 tonglan 默认改成空串，`--tonglan` 变显式 opt-in 且会打警告）。任务靠**发布账号在快手 App 先收藏这部剧**自动带入发布页，不点也能带着关联发出去；发布后到创作者中心人工确认任务卡是否带上。
  - **改版教训（通用）**：按平台文案字符串逐字定位的自动化锚点是易腐资产，平台一改版整条流程 fail-closed 打死；再遇字段动刀，先跑只读 CDP 探针拿 DOM 实况，别猜、别急着改补丁。
- **AI 声明**：`--cs ai_generated`（默认）自动勾「含AI生成内容」，把合规自检那条人工项自动化；某剧该报别的声明用 `--cs` 覆盖。
- **成片已在本地 ⇒ 重发别再拖一遍 500MB**：`node <发布目录>/publish_ks.js <剧名> --phone <账号> --execute --skip-pull`（`--skip-pull` 只跳过大片下载，仍做远端 stat + 字节对账，对不上照样 die）。11-13 两号重发用的就是这条，各自 3~4 分钟出 success。
- **publish_ks.js 退出码 0 + 历史记录 success 之后仍要看的两件事**：作品在快手 App 里真的存在、以及那条「关联变现任务」是否带上（见人工残留）。定时 `--at` 失败的记录会留在 history 里 status=failed 且 lastMessage 直指病根（例：`[ks]通栏任务未成功关联: 通栏服务行未渲染`），排查先 `cli history -p ks --phone <账号> -n 6 --json`。
- **定时发布（`--at`）两条硬前提**：① 只支持一次性、不支持每日循环；② **到点时 MatrixMedia 界面进程必须开着**（scheduler 在 GUI 主进程里，CLI 是一次性进程提交即退）。提交后 publish_ks 的终态轮询会把 `scheduled` 当"未到终态"退出——那是正常态，link2ks.sh 已改判：以 history 里 `status:"scheduled"` 记录为准报成功。

## 人工残留（不许宣称全自动可直接投放）

- **亲眼验片**：切片 DONE ≠ 可投放。抽全时间轴帧逐帧看 + 看封面是否落在最强爆点帧、人脸占比/眼睛位置/大字对比。命令见使用说明「验片」段。
- 切片节奏与叙事连贯（能否一遍看懂）、字幕安全区、听感响度。
- 发布后**打开快手 App/创作者中心确认作品真的在**，命令行成功不等于平台已过审。
- **变现任务是否真带上**：默认不点那一行，关联全靠"该账号收藏过这部剧"。发布前在目标号上收藏；发布后到创作者中心那条作品看「作者服务/关联变现任务」有没有任务卡——命令行看不见这件事，别宣称自动。多个发布号各自收藏各自的。
- 定时那条会发**同一条片子的第二份**（若立即版已上线）→ 平台查重可能拦、或产生重复作品；不想留重复就在到点前于界面撤掉该 scheduled 记录。

## 退出码

`0`=发布成功(或演练通过/定时已登记) · `2`=参数或前置闸拒 · `3`=切片 FAIL · `4`=切片 SKIP · `5`=切片 DONE 但发布失败 · `6`=切片等待超时未到终态

## 文件地图

- 驱动：`link2ks.sh`（本 skill scripts/ 有同内容副本）
- 发布腿：`publish_ks.js`（自备，细节看其头部注释）+ MatrixMedia 客户端
- 切片腿（远端 GPU 机）：`/root/duanju-10min/slice.sh` + `run_all.sh`；产物 `/data/duanju-10min-io/output/<剧名>/story/`
- 页面实况探针：改版后再遇字段动刀，先跑只读 CDP 探针拿 DOM 实况（列 label/下拉/行文本），别猜。CDP 口=运行时 matrixmedia 的 `--remote-debugging-port`（端口每次开机都变，从 renderer 进程命令行读）。
