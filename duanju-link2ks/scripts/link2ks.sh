#!/usr/bin/env bash
# link2ks.sh —— 一部剧「网盘链接 → KS 切片成片 → 快手发布」一条命令闭环。
#
# 为什么要有它：用户把 agent 当生产操作员，只输一句话。切片(slice.sh)与发布(publish_ks.js)
# 各自已自闭环，本脚本只负责把两段串起来 + 判终态决定发不发，不重造任何切片/发布逻辑。
#
# 用法：
#   bash link2ks.sh "<网盘链接?pwd=xxxx>" "<剧名>" "<快手账号标识>" [选项]
#     --execute            切片 DONE 后真发布；不加=只跑发布演练（不发任何东西）
#     --at "YYYY-MM-DD HH:MM:SS"  定时发布（须 MatrixMedia 界面在到点时开着）
#     --ver 浓缩剧|冲突短版|高光  发哪一版（默认浓缩剧；给了 --short-only 则默认冲突短版）
#     --short-only         只做冲突短版（远端 export SHORT_ONLY=1：不渲长版、不产高光，实测省 40~45min 墙钟/部）
#     --dry-slice          只体检+打印起跑命令，不起跑（先看一眼）
#     --skip-slice         盘上已有该剧成片，跳过切片直接进发布
#
# 退出码：0=发布成功(或演练通过) / 2=参数或前置闸拒 / 3=切片 FAIL / 4=切片 SKIP /
#         5=切片 DONE 但发布失败 / 6=切片等待超时未到终态
#
# 注意：本脚本含远端阻塞等待（三版全跑实测 52 集 83min / 100 集 106min；--short-only 约 38~61min），
#       务必在后台跑（agent 用 run_in_background），
#       前台会被会话超时砍断。远端等待靠 `while kill -0 PID`，不靠本机 sleep 轮询。
set -u

usage(){ sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'; }

LINK=""; DRAMA=""; PHONE=""; EXECUTE=0; AT=""; VER=""; DRY_SLICE=0; SKIP_SLICE=0
SHORT_ONLY=0
ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --execute) EXECUTE=1 ;;
    --at) AT="${2:-}"; shift ;;
    --ver) VER="${2:-}"; shift ;;
    --short-only) SHORT_ONLY=1 ;;
    --dry-slice) DRY_SLICE=1 ;;
    --skip-slice) SKIP_SLICE=1 ;;
    --help|-h) usage; exit 0 ;;
    *) ARGS+=("$1") ;;
  esac
  shift
done
[ ${#ARGS[@]} -ge 3 ] || { echo "[拒绝] 需要三个位置参数：链接 剧名 账号标识"; usage; exit 2; }
LINK="${ARGS[0]}"; DRAMA="${ARGS[1]}"; PHONE="${ARGS[2]}"
# 剧名不能含 shell/路径危险字符（会被拼进 ssh 命令）
case "$DRAMA$PHONE" in
  *\"*|*\$*|*\`*|*\;*|*\&*|*\|*|*\**|*\?*) echo "[拒绝] 剧名/账号含 \\ \" \$ \` ; & | * ? 等字符"; exit 2 ;;
esac

SLICE=/root/duanju-10min/slice.sh
PUB_DIR="${PUB_DIR:-$HOME/MatrixMedia}"   # 发布腿目录（publish_ks.js + MatrixMedia），按本机改
PUB="$PUB_DIR/publish_ks.js"
MM="$PUB_DIR/app/matrixmedia.exe"
STATUS="/tmp/duanju_${DRAMA}.status"
PIDF="/tmp/slice_${DRAMA}.pid"
say(){ echo "[$(date +%H:%M:%S)] $*"; }
die(){ say "[拒绝] $*"; exit "${2:-2}"; }

# SHORT_ONLY=1 透传给远端 slice.sh → run_all.sh（③ planner 只关高光、④ 长版整段跳过、④c 无高光）
SLENV=""
if [ "$SHORT_ONLY" = 1 ]; then
  SLENV="SHORT_ONLY=1 "
  case "$VER" in
    浓缩剧|高光) die "--short-only 不渲长版/高光，--ver 只能是 冲突短版 或留空（留空即自动取冲突短版）" ;;
  esac
  [ -z "$VER" ] && VER="冲突短版"
fi

# ---------- ① 前置闸（零副作用） ----------
command -v ssh  >/dev/null || die "本机缺 ssh"
command -v node >/dev/null || die "本机缺 node"
[ -f "$PUB" ] || die "找不到 $PUB"
ssh KS 'echo KS_OK' >/dev/null 2>&1 || die "ssh KS 不通——先起隧道：bash $PUB_DIR/tunnel_ks.sh（或确认已免密别名 KS）"
say "① 前置闸 PASS（ssh KS 通、node 在、publish_ks.js 在）"

# ---------- ② 起跑切片（远端 nohup 存活，--no-wait 立即返回） ----------
if [ "$SKIP_SLICE" = 1 ]; then
  say "② 跳过切片（--skip-slice），直接用盘上成片"
else
  if [ "$DRY_SLICE" = 1 ]; then
    say "② dry-slice：只体检+打印起跑命令（实际起跑=${SLENV}bash $SLICE '<链接>' '$DRAMA' --no-wait）"
    ssh KS "${SLENV}bash $SLICE '$LINK' '$DRAMA' --dry"
    exit 0
  fi
  say "② 起跑 KS 切片管线: ${SLENV}slice.sh '<链接>' '$DRAMA' --no-wait"
  ssh KS "${SLENV}bash $SLICE '$LINK' '$DRAMA' --no-wait" || die "slice.sh 起跑被拒（体检缺项或已有同剧实例在跑）"
  # 起跑即返回；远端 run_all.sh 已 nohup 存活，PID 落 $PIDF
  say "  起跑返回，远端 PID=$(ssh KS "cat $PIDF 2>/dev/null")"

  # ---------- ③ 远端阻塞等终态（while kill -0，勿关窗口） ----------
  say "③ 等切片到终态（远端轮询；三版全跑实测 83~106min，--short-only 约 38~61min）…"
  ssh KS "PID=\$(cat $PIDF 2>/dev/null); while kill -0 \$PID 2>/dev/null; do sleep 30; done; echo DONE_WAIT"
fi

# ---------- ④ 判终态 ----------
LAST=$(ssh KS "tail -1 $STATUS 2>/dev/null")
say "④ 切片终态: $LAST"
case "$LAST" in
  *"PIPELINE DONE"*) : ;;
  *"PIPELINE FAIL"*) die "切片 FAIL，不发布。看远端 $STATUS 与 /tmp/duanju_${DRAMA}.log" 3 ;;
  *"PIPELINE SKIP"*) die "切片 SKIP（无素材且链接无提取码），不发布" 4 ;;
  *) die "切片未到终态（最后一步=$LAST），不发布" 6 ;;
esac

# 收口四项摘要（只呈报，投放决定权在人）
say "  收口: $(ssh KS "ls -1 '/data/duanju-10min-io/output/$DRAMA/story/' 2>/dev/null | tr '\n' ' '")"

# ---------- ⑤ 发布 ----------
PUBARGS=("$DRAMA" --phone "$PHONE")
[ -n "$VER" ] && PUBARGS+=(--ver "$VER")
[ -n "$AT" ] && PUBARGS+=(--at "$AT")
[ "$EXECUTE" = 1 ] && PUBARGS+=(--execute)

if [ -n "$AT" ] && [ "$EXECUTE" = 1 ]; then
  say "  提醒：定时到点须 MatrixMedia 界面开着，否则任务作废。当前界面进程数=$(tasklist //FI "IMAGENAME eq matrixmedia.exe" 2>/dev/null | grep -ci matrixmedia)"
fi

say "⑤ 发布: node publish_ks.js ${PUBARGS[*]}"
cd "$PUB_DIR" && node publish_ks.js "${PUBARGS[@]}"
RC=$?

# 定时任务：publish_ks 的终态轮询会把 scheduled 当"未到终态"退出，这里改以记录为准
if [ -n "$AT" ] && [ "$EXECUTE" = 1 ]; then
  if "$MM" cli history -p ks --phone "$PHONE" -n 3 --json 2>/dev/null | grep -q '"status": "scheduled"'; then
    say "✓ 定时任务已登记（status=scheduled）；到点由常驻界面点火。publish_ks 轮询退出码=$RC 属预期，不代表失败。"
    exit 0
  fi
  say "✗ 未见 scheduled 记录，定时可能没登记上，去界面核对。"
  exit 5
fi

[ "$RC" = 0 ] && { say "✓ 发布链路完成"; exit 0; } || { say "✗ 发布失败（退出码 $RC）"; exit 5; }
