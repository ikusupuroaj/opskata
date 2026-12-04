#!/usr/bin/env bash
# opskata 維運修煉場：Multipass 背景服務崩潰後自動恢復，以及記憶體不足時先犧牲練習機
# 用法（用一般帳號執行，需要時會詢問 sudo 密碼）：
#   scripts/mp-guard.sh install   安裝並立刻生效（重複執行＝更新）；不會重啟 Multipass
#   scripts/mp-guard.sh status    顯示是否生效（沒生效時結束碼為 1）
#   scripts/mp-guard.sh remove    移除；不會重啟 Multipass
# 以下兩個由 systemd 呼叫，不用手動執行：
#   mp-prestart  Multipass 背景服務啟動前，結束上一次崩潰留下的 dnsmasq 與 qemu（否則它起不來）
#   oom          把練習機（lpvm- 開頭）的 qemu 設成記憶體不足時優先被結束
#
# 背景：Multipass 背景服務（snap.multipass.multipassd）崩潰後，它開的 dnsmasq 會留下來佔住 53 埠，
# 新的背景服務起不來、連續重啟到 systemd 放棄（上游問題 canonical/multipass#5476）。
# 這裡用 drop-in（追加設定）讓 systemd 永不放棄重啟，並在每次啟動前清掉殘留的 dnsmasq 與 qemu。
# 不改 KillMode：改成 control-group 會在重啟時把練習機的 qemu 一起殺掉。
set -euo pipefail

INSTALLED=/etc/opskata/mp-guard.sh       # systemd 呼叫的是這份複本（路徑固定、沒有空白，更新程式時也不會暫時消失）
MP_UNIT=snap.multipass.multipassd.service
DROPIN_DIR=/etc/systemd/system/$MP_UNIT.d
DROPIN=$DROPIN_DIR/opskata.conf
SERVICE=opskata-mp-guard
TIMER_UNIT=/etc/systemd/system/$SERVICE.timer
SVC_UNIT=/etc/systemd/system/$SERVICE.service
# 測試用：MPG_PROC 指到假的 /proc 目錄時，只印出要做的事，不送任何訊號
PROC="${MPG_PROC:-/proc}"
OOM_ADJ=500

die() { printf '[失敗] %s\n' "$1" >&2; exit 1; }
SUDO=sudo
[[ "$(id -u)" -eq 0 ]] && SUDO=""

# 程序的執行檔路徑：先看 exe 連結，讀不到（權限、程序剛結束）再用指令列第一段
proc_exe() { # $1＝pid
  local e=""
  e="$(readlink "$PROC/$1/exe" 2>/dev/null || true)"
  e="${e% (deleted)}"   # snap 更新後舊版檔案已刪除，連結後面會多這段
  if [[ -z "$e" ]]; then
    e="$(tr '\0' '\n' < "$PROC/$1/cmdline" 2>/dev/null | head -n 1 || true)"
  fi
  printf '%s' "$e"
}
proc_cmdline() { tr '\0' ' ' < "$PROC/$1/cmdline" 2>/dev/null || true; }

# 殘留的 Multipass dnsmasq：執行檔在 /snap/multipass/ 底下、檔名是 dnsmasq（libvirt、LXD 等其他 dnsmasq 不動）
find_mp_dnsmasq() {
  local d pid exe
  for d in "$PROC"/[0-9]*; do
    [[ -d "$d" ]] || continue
    pid="${d##*/}"
    exe="$(proc_exe "$pid")"
    [[ "$exe" == /snap/multipass/* && "${exe##*/}" == dnsmasq ]] && echo "$pid"
  done
  return 0
}
# 練習機的 qemu：執行檔檔名是 qemu-system-*，指令列含 /vault/instances/lpvm-（其他 Multipass 機器不動）
find_lab_qemu() {
  local d pid exe
  for d in "$PROC"/[0-9]*; do
    [[ -d "$d" ]] || continue
    pid="${d##*/}"
    exe="$(proc_exe "$pid")"
    [[ "${exe##*/}" == qemu-system-* ]] || continue
    [[ "$(proc_cmdline "$pid")" == */vault/instances/lpvm-* ]] && echo "$pid"
  done
  return 0
}

alive() { [[ -d "$PROC/$1" ]]; }
signal() { # $1＝訊號 $2＝pid
  if [[ "$PROC" != /proc ]]; then echo "（測試模式）kill -$1 $2"; return 0; fi
  kill "-$1" "$2" 2>/dev/null || true
}

# 殘留的 Multipass qemu（任何機器）：背景服務還沒啟動，所以此刻在跑的都是上次崩潰留下的。
# 它們鎖著硬碟映像檔，不結束的話新的背景服務一讀映像就失敗結束，永遠起不來（2026-12-05 測試機實測，
# 上游 canonical/multipass#5499 同樣情況）。結束後背景服務會把原本開著的機器重新開機（硬碟資料保留）。
find_mp_qemu() {
  local d pid exe
  for d in "$PROC"/[0-9]*; do
    [[ -d "$d" ]] || continue
    pid="${d##*/}"
    exe="$(proc_exe "$pid")"
    [[ "$exe" == /snap/multipass/* && "${exe##*/}" == qemu-system-* ]] && echo "$pid"
  done
  return 0
}
stop_pids() { # $1＝說明 $2＝最多等幾秒 其餘＝pid
  local what="$1" secs="$2"; shift 2
  local pids="$*" p i left
  [[ -z "$pids" ]] && return 0
  echo "opskata：結束上次崩潰留下的 $what（pid $pids）"
  for p in $pids; do signal TERM "$p"; done
  for i in $(seq 1 $((secs * 5))); do
    left=""; for p in $pids; do alive "$p" && left+="$p "; done
    [[ -z "$left" ]] && return 0
    [[ "$PROC" != /proc ]] && break
    sleep 0.2
  done
  echo "opskata：$secs 秒內沒有結束，強制結束 pid ${left% }"
  for p in $left; do signal KILL "$p"; done
  return 0
}
# 結束 qemu 之前，先用 opskata 自己的金鑰連進每台練習機執行 sync：
# 直接結束 qemu 等於拔電源，考生最後幾十秒寫的設定還在記憶體裡沒寫回硬碟，會不見（2026-12-05 測試機實測）。
# 練習機的位址從 qemu 的網卡 MAC 對主機鄰居表查（背景服務當掉了，不能問 Multipass）。
opskata_key() {
  local data=/var/lib/opskata
  [[ -r /etc/opskata/config.env ]] && data="$(sed -n 's/^OPSKATA_DATA=//p' /etc/opskata/config.env | tail -1)"
  [[ -n "$data" && -r "$data/ssh/id_ed25519" ]] && echo "$data/ssh/id_ed25519"
  return 0
}
flush_guests() {
  local key pid mac ip n=0
  key="$(opskata_key)"
  [[ -z "$key" || "$PROC" != /proc ]] && return 0
  for pid in "$@"; do
    mac="$(proc_cmdline "$pid" | grep -oiE 'mac=([0-9a-f]{2}:){5}[0-9a-f]{2}' | head -1 | cut -d= -f2 | tr 'A-F' 'a-f')"
    [[ -z "$mac" ]] && continue
    ip="$(ip -4 neigh show 2>/dev/null | awk -v m="$mac" 'tolower($5)==m && $NF!="FAILED" && $NF!="INCOMPLETE" {print $1; exit}')"
    [[ -z "$ip" ]] && continue
    timeout 8 ssh -i "$key" -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
      -o ConnectTimeout=4 "ubuntu@$ip" 'sudo sync' </dev/null >/dev/null 2>&1 &
    n=$((n + 1))
  done
  wait
  (( n )) && echo "opskata：已請 $n 台練習機把資料寫回硬碟（sync）"
  return 0
}
mp_prestart() {
  stop_pids "Multipass dnsmasq（避免 53 埠被佔住）" 3 $(find_mp_dnsmasq)
  flush_guests $(find_mp_qemu)
  stop_pids "Multipass 機器程序（qemu，鎖著映像檔會讓背景服務起不來；機器會被重新開機）" 10 $(find_mp_qemu)
  return 0
}

oom_adjust() {
  local p cur
  for p in $(find_lab_qemu); do
    cur="$(cat "$PROC/$p/oom_score_adj" 2>/dev/null || true)"
    [[ -z "$cur" || "$cur" == "$OOM_ADJ" ]] && continue
    if echo "$OOM_ADJ" > "$PROC/$p/oom_score_adj" 2>/dev/null; then
      echo "opskata：練習機 qemu（pid $p）記憶體不足時優先結束（oom_score_adj $cur → $OOM_ADJ）"
    fi
  done
  return 0
}

case "${1:-}" in
  install)
    [[ "$(readlink -f "$0")" == "$INSTALLED" ]] || $SUDO install -D -m 0755 "$0" "$INSTALLED"
    $SUDO mkdir -p "$DROPIN_DIR"
    $SUDO tee "$DROPIN" >/dev/null <<EOF
# opskata 維運修煉場：Multipass 背景服務崩潰後自動恢復（由 opskata 安裝，移除 opskata 時一併刪除）
[Unit]
# 永不放棄重啟（預設 10 秒內重啟 5 次就放棄）
StartLimitIntervalSec=0

[Service]
RestartSec=3
# 啟動前結束上次崩潰留下的 dnsmasq 與 qemu（開頭的 - 表示失敗也照常啟動）
ExecStartPre=-$INSTALLED mp-prestart
EOF
    $SUDO tee "$SVC_UNIT" >/dev/null <<EOF
[Unit]
Description=opskata 維運修煉場：記憶體不足時優先結束練習機

[Service]
Type=oneshot
ExecStart=$INSTALLED oom
EOF
    $SUDO tee "$TIMER_UNIT" >/dev/null <<EOF
[Unit]
Description=opskata 維運修煉場：每 30 秒調整練習機的記憶體優先順序

[Timer]
OnBootSec=30
OnUnitActiveSec=30
AccuracySec=5

[Install]
WantedBy=timers.target
EOF
    # 只重新讀設定；drop-in 在 Multipass 下次重啟時才用到，不主動重啟（會中斷正在用的練習機）
    $SUDO systemctl daemon-reload
    $SUDO systemctl enable --now "$SERVICE.timer" >/dev/null 2>&1 || die "計時器啟動失敗，請看 systemctl status $SERVICE.timer"
    echo "已生效：Multipass 崩潰後會自動清掉殘留的 dnsmasq 與機器程序並重啟；練習機記憶體優先順序每 30 秒調整一次。"
    ;;
  status)
    ok=1
    if [[ -f "$DROPIN" ]]; then echo "Multipass 自動恢復設定：已安裝（$DROPIN）"; else echo "Multipass 自動恢復設定：沒有安裝"; ok=0; fi
    if systemctl is-active --quiet "$SERVICE.timer" 2>/dev/null; then echo "練習機記憶體優先順序計時器：執行中"; else echo "練習機記憶體優先順序計時器：沒有執行"; ok=0; fi
    (( ok )) || exit 1
    ;;
  remove)
    $SUDO systemctl disable --now "$SERVICE.timer" 2>/dev/null || true
    $SUDO rm -f "$DROPIN" "$TIMER_UNIT" "$SVC_UNIT" "$INSTALLED"
    $SUDO rmdir "$DROPIN_DIR" 2>/dev/null || true
    $SUDO systemctl daemon-reload
    echo "已移除 Multipass 自動恢復與練習機記憶體優先順序設定（Multipass 沒有重啟）。"
    ;;
  mp-prestart) mp_prestart ;;
  oom) oom_adjust ;;
  *)
    sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
