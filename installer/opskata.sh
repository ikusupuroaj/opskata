#!/usr/bin/env bash
# opskata 維運修煉場：安裝與管理程式（單一檔案，程式本體附在檔案最後）
# 用法：
#   sudo ./opskata                 進入全螢幕選單（安裝、更新、狀態、環境評分、設定、移除、使用方式）
#   sudo ./opskata install  [--port N] [--mode shared|personal] [--expose local|all|<網段,網段>] [--user 帳號] [--yes]
#   sudo ./opskata update   [--yes]
#   sudo ./opskata config   [--port N] [--mode …] [--expose …] [--yes]
#   sudo ./opskata uninstall --level 1|2|3 [--remove-deps] [--yes]
#   ./opskata status | score | usage | about | --version | --help
#   install、update、config、uninstall 沒加 --yes 時，會在終端機上逐項詢問、確認（少給的選項用選單問）
# 這個檔案由 scripts/build-installer.sh 產生：原始碼在 installer/opskata.sh，最後一行之後是程式本體（tar.gz 的 base64）。
set -uo pipefail

APP=opskata
VERSION="__OPSKATA_VERSION__"
AUTHOR="ikusupuroaj"
LICENSE_NAME="MIT"
PROJECT_URL="https://github.com/ikusupuroaj/opskata"
TITLE="opskata 維運修煉場"
SLOGAN="Real Systems. Real Skills.／真實系統，實戰驗證。"

PREFIX=/opt/opskata
ETC=/etc/opskata
DATA=/var/lib/opskata
LOGDIR=/var/log/opskata
CONFIG=$ETC/config.env
RECORD=$ETC/installed.env          # 安裝紀錄：版本、執行帳號、哪些軟體是本程式裝的
UNIT=/etc/systemd/system/opskata.service
BIN=/usr/local/sbin/opskata
LEGACY_UNIT=/etc/systemd/system/lab-portal.service   # 舊版（名稱 lab-portal，裝在家目錄）
DEFAULT_PORT=8790
NODE_MIN_MAJOR=22
SELF="$(readlink -f "$0" 2>/dev/null || echo "$0")"
INSTALL_LOG="$LOGDIR/install.log"

# ---------------------------------------------------------------- 共用小工具
say()  { printf '%s\n' "$*"; }
die()  { ui_msg "無法繼續" "$*"; exit 1; }
log()  { mkdir -p "$LOGDIR" 2>/dev/null; printf '[%s] %s\n' "$(date '+%F %T')" "$*" >> "$INSTALL_LOG" 2>/dev/null || true; }
is_root() { [[ "$(id -u)" -eq 0 ]]; }
installed() { [[ -f "$RECORD" && -d "$PREFIX" ]]; }
rec() { sed -n "s/^$1=//p" "$RECORD" 2>/dev/null | tail -1 | tr -d '"'; }
cfg() { sed -n "s/^$1=//p" "$CONFIG" 2>/dev/null | tail -1 | tr -d '"'; }
# 改設定檔的一個值（沒有就加在最後）；值裡不會有換行
set_cfg() {
  local k="$1" v="$2" f="${3:-$CONFIG}"
  if grep -q "^$k=" "$f" 2>/dev/null; then
    local tmp; tmp="$(mktemp)"; awk -v k="$k" -v v="$v" 'BEGIN{FS=OFS="="} $1==k{print k "=" v; next} {print}' "$f" > "$tmp" && cat "$tmp" > "$f"; rm -f "$tmp"
  else printf '%s=%s\n' "$k" "$v" >> "$f"; fi
}
payload_line() { awk '/^__OPSKATA_PAYLOAD_BELOW__$/{print NR + 1; exit}' "$SELF"; }
has_payload() { [[ -n "$(payload_line)" ]]; }
extract_payload() { # $1＝目的資料夾
  local n; n="$(payload_line)"; [[ -n "$n" ]] || return 1
  mkdir -p "$1" && tail -n +"$n" "$SELF" | base64 -d | tar xz -C "$1"
}
valid_port() { [[ "$1" =~ ^[0-9]+$ ]] && (( $1 >= 1024 && $1 <= 65535 )); }
valid_cidrs() { # 逗號分隔的 IPv4 或 IPv4/前綴
  local IFS=, x
  for x in $1; do
    x="${x// /}"
    [[ "$x" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})(/([0-9]{1,2}))?$ ]] || return 1
    (( BASH_REMATCH[1] <= 255 && BASH_REMATCH[2] <= 255 && BASH_REMATCH[3] <= 255 && BASH_REMATCH[4] <= 255 )) || return 1
    [[ -z "${BASH_REMATCH[6]}" ]] || (( BASH_REMATCH[6] <= 32 )) || return 1
  done
}
find_node() { # 印出符合版本的 node 路徑
  local n v
  for n in /snap/bin/node "$(command -v node 2>/dev/null)"; do
    [[ -n "$n" && -x "$n" ]] || continue
    v="$("$n" -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || continue
    [[ "$v" =~ ^[0-9]+$ ]] && (( v >= NODE_MIN_MAJOR )) && { echo "$n"; return 0; }
  done
  return 1
}
host_names() { # 這台主機的名稱與 IPv4（給「網址列允許的主機名稱」用）
  { hostname 2>/dev/null; hostname -f 2>/dev/null; hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9.]+$'; } | awk 'NF && !seen[$0]++' | paste -sd, -
}
lan_suggest() { # 建議的來源網段：本機各網卡的 IPv4 網段，加上 Tailscale
  ip -o -4 addr show scope global 2>/dev/null | awk '$2 !~ /^(mpqemubr|lxdbr|docker|virbr|tailscale)/ {print $4}' | while read -r c; do
    local ip="${c%/*}" bits="${c#*/}"
    python3 -c "import ipaddress,sys;print(ipaddress.ip_network(sys.argv[1],strict=False))" "$ip/$bits" 2>/dev/null
  done | awk '!seen[$0]++' | paste -sd, -
}

# ---------------------------------------------------------------- 畫面（whiptail 全螢幕；不行時退回純文字）
NONINT=0; ASSUME_YES=0; UI=text
pick_ui() {
  local cols lines
  cols="$(tput cols 2>/dev/null || echo 0)"; lines="$(tput lines 2>/dev/null || echo 0)"
  if (( NONINT )); then UI=none
  elif [[ -t 0 && -t 1 ]] && command -v whiptail >/dev/null 2>&1 && (( cols >= 76 && lines >= 22 )); then UI=whiptail
  else UI=text; fi
  WT_H=$(( lines > 0 ? lines - 4 : 20 )); (( WT_H > 30 )) && WT_H=30
  WT_W=$(( cols > 0 ? cols - 8 : 72 )); (( WT_W > 100 )) && WT_W=100
}
BACKTITLE="$TITLE ${VERSION}｜授權 ${LICENSE_NAME}｜${PROJECT_URL}"
wt() { whiptail --backtitle "$BACKTITLE" "$@" 3>&1 1>&2 2>&3; }
ui_msg() { # 標題 內文
  case "$UI" in
    whiptail) wt --title "$1" --msgbox "$2" "$WT_H" "$WT_W" ;;
    text) printf '\n== %s\n%s\n' "$1" "$2"; read -r -p "（按 Enter 繼續）" _ </dev/tty ;;
    *) printf '\n== %s\n%s\n' "$1" "$2" ;;
  esac
}
ui_file() { # 標題 檔案（可捲動）
  case "$UI" in
    whiptail) whiptail --backtitle "$BACKTITLE" --title "$1" --scrolltext --textbox "$2" "$WT_H" "$WT_W" ;;
    text) printf '\n== %s\n' "$1"; cat "$2"; read -r -p "（按 Enter 繼續）" _ </dev/tty ;;
    *) printf '\n== %s\n' "$1"; cat "$2" ;;
  esac
}
ui_yesno() { # 標題 內文 → 0＝是
  case "$UI" in
    whiptail) wt --title "$1" --yes-button "確定" --no-button "取消" --yesno "$2" "$WT_H" "$WT_W" ;;
    text) local a; printf '\n== %s\n%s\n' "$1" "$2"; read -r -p "確定嗎？(y/N) " a </dev/tty; [[ "$a" =~ ^[Yy] ]] ;;
    *) printf '\n== %s\n%s\n' "$1" "$2"; (( ASSUME_YES )) && { say "（--yes：自動確定）"; return 0; }; say "需要確認：請加 --yes 參數。"; return 1 ;;
  esac
}
ui_input() { # 標題 說明 預設值 → 印出輸入
  case "$UI" in
    whiptail) wt --title "$1" --inputbox "$2" 12 "$WT_W" "$3" ;;
    text) local a; printf '\n== %s\n%s\n' "$1" "$2" >&2; read -r -p "（預設 $3）> " a </dev/tty; echo "${a:-$3}" ;;
    *) echo "$3" ;;
  esac
}
ui_menu() { # 標題 說明 預設 tag1 文字1 tag2 文字2 … → 印出選到的 tag
  local title="$1" text="$2" def="$3"; shift 3
  case "$UI" in
    whiptail)
      local n=$(( $# / 2 )); local mh=$(( WT_H - 10 )); (( mh > n )) && mh=$n; (( mh < 3 )) && mh=3
      wt --title "$title" --ok-button "選擇" --cancel-button "返回" --default-item "$def" --menu "$text" "$WT_H" "$WT_W" "$mh" "$@" ;;
    text)
      printf '\n== %s\n%s\n' "$title" "$text" >&2
      local tags=() i=1
      while (( $# )); do printf '  %d) %s\n' "$i" "$2" >&2; tags+=("$1"); shift 2; i=$((i+1)); done
      local a; read -r -p "選擇編號（Enter 返回）> " a </dev/tty
      [[ "$a" =~ ^[0-9]+$ ]] && (( a >= 1 && a <= ${#tags[@]} )) && { echo "${tags[$((a-1))]}"; return 0; }
      return 1 ;;
    *) echo "$def" ;;
  esac
}

# 每行最多留 N 個字（以字為單位；cut -c 以位元組計，會把中文切成亂碼）
clip() { local LC_ALL="${CLIP_LOCALE:-C.UTF-8}" line; while IFS= read -r line || [[ -n "$line" ]]; do printf '%s\n' "${line:0:$1}"; done; }

# 依序執行步驟：「標籤|函式」…；輸出寫進安裝紀錄，畫面只顯示進度。任何一步失敗就停下並回報。
run_steps() {
  local title="$1"; shift
  local total=$# i=0 item label fn status_file; status_file="$(mktemp)"; echo ok > "$status_file"
  log "== $title 開始（版本 $VERSION）"
  if [[ "$UI" == whiptail ]]; then
    {
      for item in "$@"; do
        label="${item%%|*}"; fn="${item#*|}"
        printf 'XXX\n%d\n%s\nXXX\n' $(( i * 100 / total )) "[$((i+1))/$total] $label…"
        log "-- $label"
        if ! "$fn" >> "$INSTALL_LOG" 2>&1; then echo "fail|$label" > "$status_file"; break; fi
        i=$((i+1))
      done
      printf 'XXX\n100\n完成\nXXX\n'
    } | whiptail --backtitle "$BACKTITLE" --title "$title" --gauge "準備中…" 8 "$WT_W" 0
  else
    for item in "$@"; do
      label="${item%%|*}"; fn="${item#*|}"
      printf '[%d/%d] %s…' $((i+1)) "$total" "$label"
      log "-- $label"
      if ! "$fn" >> "$INSTALL_LOG" 2>&1; then echo " 失敗"; echo "fail|$label" > "$status_file"; break; fi
      echo " 完成"; i=$((i+1))
    done
  fi
  local st; st="$(cat "$status_file")"; rm -f "$status_file"
  if [[ "$st" == ok ]]; then log "== $title 完成"; return 0; fi
  log "== $title 失敗：${st#fail|}"
  ui_msg "$title 失敗" "停在「${st#fail|}」這一步。

最後幾行紀錄：
$(tail -n 12 "$INSTALL_LOG" | clip $((WT_W - 6)))

完整紀錄：$INSTALL_LOG
處理後再執行一次 sudo opskata 即可（已完成的步驟會自動略過或覆蓋）。"
  return 1
}

# ---------------------------------------------------------------- 環境評分（只讀，不改任何東西）
SCORE=0; SCORE_FAILS=0; SCORE_TEXT=""
score_env() { # $1＝要檢查的連接埠
  local port="${1:-$(cfg LAB_PORT)}"; port="${port:-$DEFAULT_PORT}"
  local pts=0 max=0 fails=0 out=""
  item() { # 結果 說明
    max=$((max + 2))
    case "$1" in
      ok)   pts=$((pts + 2)); out+="  [通過]     $2"$'\n' ;;
      warn) pts=$((pts + 1)); out+="  [建議加強] $2"$'\n' ;;
      fail) fails=$((fails + 1)); out+="  [不通過]   $2"$'\n' ;;
      *)    pts=$((pts + 1)); out+="  [未能檢查] $2"$'\n' ;;
    esac
  }
  info() { out+="  [說明]     $1"$'\n'; }
  # 1. 作業系統
  if [[ -r /etc/os-release ]]; then
    # 在子程序讀（os-release 也有 VERSION 變數，直接載入會蓋掉本程式的版本號）
    local ID VERSION_ID PRETTY_NAME
    IFS='|' read -r ID VERSION_ID PRETTY_NAME < <(. /etc/os-release; echo "${ID:-}|${VERSION_ID:-0}|${PRETTY_NAME:-}")
    if [[ "$ID" == ubuntu ]]; then
      if [[ "${VERSION_ID%%.*}" =~ ^[0-9]+$ ]] && (( ${VERSION_ID%%.*} >= 24 )); then item ok "作業系統：$PRETTY_NAME"; else item warn "作業系統：$PRETTY_NAME（建議 24.04 以上，較舊版本未測試）"; fi
    else item fail "作業系統：${PRETTY_NAME:-不明}（目前只支援 Ubuntu）"; fi
  else item unknown "作業系統：讀不到 /etc/os-release"; fi
  # 2. 處理器架構
  case "$(uname -m)" in
    x86_64) item ok "處理器架構：x86-64" ;;
    aarch64) item warn "處理器架構：ARM64（尚未測試）" ;;
    *) item fail "處理器架構：$(uname -m)（不支援）" ;;
  esac
  # 3. 核心數
  local cpus; cpus="$(nproc 2>/dev/null)"
  if [[ -z "$cpus" ]]; then item unknown "處理器核心：讀不到"
  elif (( cpus < 2 )); then item fail "處理器核心：$cpus 核（至少 2 核）"
  elif (( cpus < 4 )); then item warn "處理器核心：$cpus 核（可用；多台主機的題目建議 4 核）"
  else item ok "處理器核心：$cpus 核"; fi
  # 4. 記憶體
  local mem_mb; mem_mb="$(awk '/^MemTotal:/{print int($2/1024)}' /proc/meminfo 2>/dev/null)"
  if [[ -z "$mem_mb" ]]; then item unknown "記憶體：讀不到"
  elif (( mem_mb < 3400 )); then item fail "記憶體：${mem_mb} MB（至少 4 GB）"
  elif (( mem_mb < 7400 )); then item warn "記憶體：${mem_mb} MB（單台題目可用；多台、巢狀虛擬機的題目建議 8 GB）"
  else item ok "記憶體：${mem_mb} MB"; fi
  # 5. 磁碟
  local target=/var/snap; [[ -d $target ]] || target=/
  local free_gb; free_gb="$(df -Pk "$target" 2>/dev/null | awk 'NR==2{print int($4/1024/1024)}')"
  if [[ -z "$free_gb" ]]; then item unknown "磁碟可用空間：讀不到"
  elif (( free_gb < 20 )); then item fail "磁碟可用空間：${free_gb} GB（至少 20 GB；網站固定保留 5 GB 不給練習機用）"
  elif (( free_gb < 40 )); then item warn "磁碟可用空間：${free_gb} GB（可用；建議 40 GB 以上）"
  else item ok "磁碟可用空間：${free_gb} GB"; fi
  # 6. 硬體虛擬化
  if [[ -e /dev/kvm ]]; then item ok "硬體虛擬化：可用（有 /dev/kvm）"
  elif grep -qwE 'vmx|svm' /proc/cpuinfo 2>/dev/null; then item fail "硬體虛擬化：處理器支援但沒有 /dev/kvm（sudo modprobe kvm_intel 或 kvm_amd）"
  else item fail "硬體虛擬化：未開啟（虛擬機請開「巢狀虛擬化」，實體機請到 BIOS 開 VT-x／AMD-V）"; fi
  # 7. systemd、snap
  if [[ -d /run/systemd/system ]]; then item ok "systemd：有"; else item fail "systemd：沒有（容器、WSL 不支援）"; fi
  if command -v snap >/dev/null 2>&1; then item ok "snap：有"; else item fail "snap：沒有（sudo apt install snapd）"; fi
  # 8. 連接埠
  local listen; listen="$(ss -Hltn "sport = :$port" 2>/dev/null)"
  if ! command -v ss >/dev/null 2>&1; then item unknown "連接埠 $port：沒有 ss 指令"
  elif [[ -z "$listen" ]]; then item ok "連接埠 $port：空著"
  elif port_is_ours "$port"; then item ok "連接埠 $port：由已安裝的 opskata（或舊版）使用，安裝／更新沒問題"
  else item fail "連接埠 $port：已被其他程式佔用（安裝時可改用別的連接埠）"; fi
  # 9. 對外網路
  if curl -sS -o /dev/null --max-time 15 -I https://cloud-images.ubuntu.com/ 2>/dev/null; then item ok "對外網路：可連到 Ubuntu 映像站"
  else item fail "對外網路：連不到 cloud-images.ubuntu.com（練習機要從這裡下載映像）"; fi
  # 10. Multipass、Node.js（缺了安裝時會補）
  if command -v multipass >/dev/null 2>&1; then item ok "Multipass：已安裝（$(snap list multipass 2>/dev/null | awk 'NR==2{print $2}')）"
  else item ok "Multipass：沒有，安裝時會自動裝（snap）"; fi
  # 額外網卡要接的網橋（server/labenv.js 的 EXTRA_NETWORK）：Multipass 1.17 背景服務一啟動就自己建好 mpqemubrzone1～3，
  # opskata 不建立網橋。找不到時只警告不擋安裝：只影響有額外網卡的網路題（2026-12-08 全新機器實測）
  local xbr; xbr="$(cfg LAB_EXTRA_NETWORK)"; xbr="${xbr:-mpqemubrzone2}"
  if ! command -v multipass >/dev/null 2>&1; then info "額外網卡網橋 $xbr：Multipass 裝好、啟動後會自動建立；安裝完可再執行 sudo opskata score 確認"
  elif ip link show "$xbr" >/dev/null 2>&1; then item ok "額外網卡網橋 $xbr：有（網路題的額外網卡接在這裡）"
  else item warn "額外網卡網橋 $xbr：找不到。有額外網卡的網路題（IP 設定、bonding、路由）會建不起來；用 ip -br link | grep mpqemubr 看實際名稱，改了 LAB_EXTRA_NETWORK 就要對得上"; fi
  if find_node >/dev/null; then item ok "Node.js：$("$(find_node)" -v)"; else item ok "Node.js：沒有 ${NODE_MIN_MAJOR} 版以上，安裝時會自動裝 24 版（snap）"; fi
  # 11. 防火牆
  if command -v nft >/dev/null 2>&1; then item ok "防火牆指令 nft：有"; else item ok "防火牆指令 nft：沒有，安裝時自動補裝（不會啟用 nftables 服務）"; fi
  if ! is_root; then info "主機防火牆 ufw：沒有 sudo 讀不到狀態（用 sudo ./opskata score 可看到）"
  elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then info "主機防火牆 ufw：啟用中（選「對外開放」時會自動開關連接埠）"
  else info "主機防火牆 ufw：沒有啟用（選「對外開放」時不需開連接埠，來源限制改由網站本身把關）"; fi
  if [[ -f "$LEGACY_UNIT" ]]; then info "偵測到舊版（lab-portal，裝在 $(legacy_dir)）：安裝時會詢問並搬移設定與練習紀錄"; fi
  SCORE=$(( max > 0 ? pts * 100 / max : 0 )); SCORE_FAILS=$fails
  local verdict
  if (( fails > 0 )); then verdict="有 $fails 項不通過，請先處理再安裝。"
  elif (( SCORE >= 90 )); then verdict="很適合，可以安裝。"
  else verdict="可以安裝，有幾項建議加強（多台主機、巢狀虛擬機的題目可能較慢或資源不足）。"; fi
  SCORE_TEXT="環境評分：${SCORE} 分（滿分 100）— $verdict"$'\n\n'"$out"$'\n'"評分方式：通過得滿分、建議加強或未能檢查得一半、不通過 0 分；有不通過就不能安裝。"
}
screen_score() { score_env "${1:-}"; local f; f="$(mktemp)"; printf '%s\n' "$SCORE_TEXT" > "$f"; ui_file "環境評分" "$f"; rm -f "$f"; }

# 連接埠目前是不是被「自己」佔著：opskata 在跑且就是這個連接埠，或舊版在跑且就是舊版的連接埠
port_is_ours() {
  local p="$1"
  systemctl is-active --quiet opskata 2>/dev/null && [[ "$p" == "$(cfg LAB_PORT)" ]] && return 0
  systemctl is-active --quiet lab-portal 2>/dev/null && [[ "$p" == "$(legacy_port)" || ( -z "$(legacy_port)" && "$p" == "$DEFAULT_PORT" ) ]] && return 0
  return 1
}
# 選項不合法：不互動時直接結束；在選單裡則顯示訊息、回到上一層
bad_opt() { if (( NONINT )); then die "$1"; fi; ui_msg "設定不合法" "$1"; return 1; }

# ---------------------------------------------------------------- 舊版搬家
legacy_dir()  { sed -n 's/^WorkingDirectory=//p' "$LEGACY_UNIT" 2>/dev/null | head -1; }
legacy_user() { sed -n 's/^User=//p' "$LEGACY_UNIT" 2>/dev/null | head -1; }
legacy_port() { local d; d="$(legacy_dir)"; [[ -n "$d" ]] && sed -n 's/^LAB_PORT=//p' "$d/config.env" 2>/dev/null | tail -1 | tr -d '"'; }
MIGRATE=0
step_migrate() {
  local od; od="$(legacy_dir)"
  systemctl disable --now lab-portal 2>/dev/null || true
  if [[ -f "$od/config.env" ]]; then # 搬 LAB_ 開頭的設定（主機位址與網址名稱由新設定重新決定）
    grep -E '^LAB_[A-Z_]+=' "$od/config.env" | grep -vE '^LAB_(HOST|ALLOWED_HOSTS)=' | while IFS='=' read -r k v; do set_cfg "$k" "$v"; done
  fi
  if [[ -f "$od/state/sessions.json" && ! -f "$DATA/sessions.json" ]]; then
    install -o "$RUN_USER" -g "$RUN_USER" -m 0640 "$od/state/sessions.json" "$DATA/sessions.json"
  fi
  [[ -f "$od/state/server.log" ]] && install -o "$RUN_USER" -g "$RUN_USER" -m 0640 "$od/state/server.log" "$LOGDIR/server-legacy.log"
  rm -f "$LEGACY_UNIT"; systemctl daemon-reload
  echo "舊版已停用並搬移；舊資料夾 $od 保留，確認沒問題後可自行刪除。"
}

# ---------------------------------------------------------------- 安裝步驟（每個函式成功回 0）
RUN_USER=""; OPT_PORT=""; OPT_MODE=""; OPT_EXPOSE=""; OPT_USER=""; OPT_LEVEL=""; OPT_RMDEPS=0
DEP_MULTIPASS=0; DEP_NODE=0; DEP_NFT=0
# Multipass 只信任「第一個連上它的帳號」，之後換別的帳號（包括 root）會被拒絕。
# 所以本程式一律用網站的執行帳號操作 Multipass，絕不用 root 連（root 先連會讓網站帳號被鎖在外面）。
mp_user() { local u="${RUN_USER:-$(rec RUN_USER)}"; u="${u:-${OPSKATA_RUN_USER:-${SUDO_USER:-}}}"; [[ "$u" != root ]] && echo "$u"; }
mp() { local u; u="$(mp_user)"; [[ -n "$u" ]] || return 1; sudo -u "$u" -H multipass "$@"; }
step_multipass() {
  if ! command -v multipass >/dev/null 2>&1; then snap install multipass || return 1; DEP_MULTIPASS=1; fi
  local i out=""; for i in $(seq 1 30); do out="$(mp list 2>&1)" && return 0; grep -qi "not authenticated" <<<"$out" && break; sleep 2; done
  if grep -qi "not authenticated" <<<"$out"; then
    echo "Multipass 已經信任別的帳號，帳號 $RUN_USER 被拒絕。處理：用之前操作過 Multipass 的帳號執行 multipass set local.passphrase 設一組密語，"
    echo "再用 $RUN_USER 執行 multipass authenticate 輸入同一組密語，然後重新安裝。"
  elif grep -qi "permission denied" <<<"$out"; then
    echo "帳號 $RUN_USER 不能操作 Multipass（通常要在 sudo 群組）：sudo usermod -aG sudo $RUN_USER 後重新登入"
  else
    echo "Multipass 沒有回應：sudo snap restart multipass，等 1 分鐘再試。訊息：$(tail -2 <<<"$out")"
  fi
  return 1
}
step_node() {
  find_node >/dev/null && return 0
  snap install node --classic --channel=24/stable || return 1
  DEP_NODE=1; find_node >/dev/null
}
step_dirs() {
  local grp; grp="$(id -gn "$RUN_USER")" || return 1
  install -d -m 0750 -o root -g "$grp" "$ETC"
  install -d -m 0750 -o "$RUN_USER" -g "$grp" "$DATA" "$LOGDIR"
  touch "$INSTALL_LOG"; chmod 0640 "$INSTALL_LOG"
  [[ -f "$CONFIG" ]] || : > "$CONFIG"
  chown root:"$grp" "$CONFIG"; chmod 0640 "$CONFIG"
}
step_files() { # 解開程式本體到暫存位置，再整個換上去（失敗時舊的還在）
  rm -rf "$PREFIX.new"
  extract_payload "$PREFIX.new" || return 1
  [[ -f "$PREFIX.new/server/server.js" ]] || { echo "程式本體不完整"; return 1; }
  chown -R root:root "$PREFIX.new"; chmod -R a+rX,go-w "$PREFIX.new"
  rm -rf "$PREFIX.old"; [[ -d "$PREFIX" ]] && mv "$PREFIX" "$PREFIX.old"
  mv "$PREFIX.new" "$PREFIX"
}
step_config() {
  local mode="$OPT_MODE" port="$OPT_PORT" expose="$OPT_EXPOSE"
  [[ -s "$CONFIG" ]] || printf '%s\n' "# $TITLE 設定（改完執行 sudo systemctl restart opskata，或用 sudo opskata 的「設定」畫面）" > "$CONFIG"
  set_cfg OPSKATA_DATA "$DATA"
  set_cfg OPSKATA_MODE "$mode"
  # 個人模式：不限每人、每台電腦的題數；改回共用時，把個人模式設的 0 改回預設 1（其他自訂值不動）
  local k; for k in LAB_MAX_PER_USER LAB_MAX_PER_IP; do
    if [[ "$mode" == personal ]]; then set_cfg "$k" 0; elif [[ "$(cfg "$k")" == 0 ]]; then set_cfg "$k" 1; fi
  done
  set_cfg LAB_PORT "$port"
  if [[ "$expose" == local ]]; then
    set_cfg OPSKATA_EXPOSE local; set_cfg OPSKATA_ALLOW ""; set_cfg LAB_HOST 127.0.0.1; set_cfg LAB_ALLOWED_HOSTS ""
  else
    set_cfg OPSKATA_EXPOSE open; set_cfg LAB_HOST 0.0.0.0; set_cfg LAB_ALLOWED_HOSTS "$(host_names)"
    if [[ "$expose" == all ]]; then set_cfg OPSKATA_ALLOW ""; else set_cfg OPSKATA_ALLOW "$expose"; fi
  fi
}
step_service() {
  local node; node="$(find_node)" || return 1
  cat > "$UNIT" <<EOF
[Unit]
Description=$TITLE 後端
After=network-online.target snap.multipass.multipassd.service
Wants=network-online.target

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$PREFIX
EnvironmentFile=$CONFIG
Environment=PATH=/snap/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$node server/server.js
Restart=always
RestartSec=3
# 記憶體不足時不要先結束網站（練習機另外設成優先結束，見 scripts/mp-guard.sh）
OOMScoreAdjust=-500
StandardOutput=append:$LOGDIR/server.log
StandardError=append:$LOGDIR/server.log

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload && systemctl enable opskata >/dev/null 2>&1
}
step_guard() {
  command -v nft >/dev/null 2>&1 || DEP_NFT=1
  "$PREFIX/scripts/vm-guard.sh" install
}
step_mpguard() { "$PREFIX/scripts/mp-guard.sh" install || echo "（Multipass 自動恢復沒設定成功，不影響使用）"; return 0; }
step_logrotate() { "$PREFIX/scripts/log-rotate.sh" install "$LOGDIR" || echo "（紀錄檔自動分割沒設定成功，不影響使用）"; return 0; }
step_firewall() { fw_close; fw_open; }
step_start() {
  systemctl restart opskata || return 1
  local port; port="$(cfg LAB_PORT)"; local i
  for i in $(seq 1 30); do
    curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:$port/api/labs" && { echo "網頁有回應"; return 0; }
    sleep 1
  done
  echo "30 秒內網頁沒有回應，最後的服務紀錄："; tail -n 20 "$LOGDIR/server.log"; return 1
}
step_command() { [[ "$SELF" == "$BIN" ]] || install -m 0755 "$SELF" "$BIN"; }
step_record() {
  local old_mp old_node old_nft
  old_mp="$(rec DEP_MULTIPASS)"; old_node="$(rec DEP_NODE)"; old_nft="$(rec DEP_NFT)"
  # 先讀出舊值再寫檔（cat > 會先清空檔案，寫的時候才讀就讀不到了）
  local ver="$VERSION" at; at="$(date '+%F %T')"
  if (( KEEP_RECORD_VERSION )); then ver="$(rec VERSION)"; ver="${ver:-$VERSION}"; at="$(rec INSTALLED_AT)"; at="${at:-$(date '+%F %T')}"; fi
  cat > "$RECORD" <<EOF
# $TITLE 安裝紀錄（移除時用來判斷哪些軟體是本程式裝的；請勿手動修改）
VERSION=$ver
RUN_USER=$RUN_USER
INSTALLED_AT=$at
DEP_MULTIPASS=$(( DEP_MULTIPASS || ${old_mp:-0} ))
DEP_NODE=$(( DEP_NODE || ${old_node:-0} ))
DEP_NFT=$(( DEP_NFT || ${old_nft:-0} ))
FIREWALL=$FW_USED
EOF
  chmod 0644 "$RECORD"
}

# ---------------------------------------------------------------- 防火牆（只動自己加的、帶 opskata 註記的規則）
FW_USED=none; KEEP_RECORD_VERSION=0
ufw_active() { command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; }
fw_close() {
  command -v ufw >/dev/null 2>&1 || return 0
  local line
  ufw show added 2>/dev/null | grep "comment 'opskata'" | while read -r line; do
    # 例：ufw allow from X to any port P proto tcp comment 'opskata' → ufw delete allow from X …（內容來自 ufw 自己的輸出）
    eval "ufw delete ${line#ufw }" >/dev/null 2>&1 || true
  done
  return 0
}
fw_open() {
  FW_USED=none
  [[ "$(cfg OPSKATA_EXPOSE)" == open ]] || return 0
  ufw_active || { echo "ufw 沒有啟用：不需開連接埠（來源限制由網站本身把關）"; return 0; }
  local port allow src; port="$(cfg LAB_PORT)"; allow="$(cfg OPSKATA_ALLOW)"
  if [[ -z "$allow" ]]; then ufw allow proto tcp from any to any port "$port" comment opskata || return 1
  else for src in ${allow//,/ }; do ufw allow proto tcp from "$src" to any port "$port" comment opskata || return 1; done; fi
  FW_USED=ufw
}

# ---------------------------------------------------------------- 問答：安裝選項
ask_options() { # 互動或參數決定 RUN_USER、OPT_*
  local cur_port cur_mode cur_expose
  cur_port="$(cfg LAB_PORT)"; cur_mode="$(cfg OPSKATA_MODE)"; cur_expose="$(cfg OPSKATA_EXPOSE)"
  [[ -n "$cur_port" ]] || { (( MIGRATE )) && cur_port="$(legacy_port)"; } # 搬舊版：沿用舊版的連接埠
  if [[ "$cur_expose" == open ]]; then cur_expose="$(cfg OPSKATA_ALLOW)"; cur_expose="${cur_expose:-all}"; fi
  # 執行帳號
  RUN_USER="${OPT_USER:-$(rec RUN_USER)}"
  [[ -n "$RUN_USER" ]] || { (( MIGRATE )) && RUN_USER="$(legacy_user)"; }
  [[ -n "$RUN_USER" ]] || RUN_USER="${OPSKATA_RUN_USER:-${SUDO_USER:-}}"
  if [[ -z "$RUN_USER" || "$RUN_USER" == root ]]; then
    RUN_USER="$(ui_input "執行帳號" "網站後端要用哪個一般帳號執行？（要能用 sudo，Multipass 才讓它操作；不能是 root）" "")" || return 1
  fi
  { id "$RUN_USER" >/dev/null 2>&1 && [[ -n "$RUN_USER" && "$RUN_USER" != root ]]; } || { bad_opt "帳號「$RUN_USER」不存在或是 root。請用一般帳號執行 sudo ./opskata，或加 --user <帳號>。"; return 1; }
  # 安裝模式
  if [[ -z "$OPT_MODE" ]]; then
    OPT_MODE="$(ui_menu "安裝模式" "這台主機要怎麼用？（之後可在「設定」改）" "${cur_mode:-shared}" \
      shared "共用：多人用瀏覽器連進來練單題（每人同時 1 題，記憶體不夠時排隊）" \
      personal "個人：自己一個人用（可以考模擬考試；模擬考試只在個人模式開放）")" || return 1
  fi
  [[ "$OPT_MODE" =~ ^(shared|personal)$ ]] || { bad_opt "--mode 只能是 shared 或 personal"; return 1; }
  # 連接埠
  if [[ -z "$OPT_PORT" ]]; then
    OPT_PORT="$(ui_input "連接埠" "網站要用哪個連接埠？（1024–65535）" "${cur_port:-$DEFAULT_PORT}")" || return 1
  fi
  valid_port "$OPT_PORT" || { bad_opt "連接埠 $OPT_PORT 不合法（要 1024–65535 的數字）"; return 1; }
  # 對外開放
  if [[ -z "$OPT_EXPOSE" ]]; then
    local pick
    pick="$(ui_menu "誰可以連進來" "網站沒有 HTTPS、沒有帳號登入（只靠瀏覽器憑證區分學員）。

只限本機最安全：學員用 ssh 通道連進來（連線本身有加密）。
對外開放：同一網路的人直接用瀏覽器打開，方便但不加密；請只在信任的網路（教室、公司內網、Tailscale）使用。" \
      "$([[ "${cur_expose:-local}" == local ]] && echo local || ([[ "$cur_expose" == all ]] && echo all || echo cidr))" \
      local "只限本機（建議）：學員用 ssh 通道連線，不開防火牆" \
      cidr "對外開放給指定網段（例如教室網段、Tailscale）" \
      all "對外開放給所有來源（風險最高，只適合封閉網路）")" || return 1
    case "$pick" in
      local|all) OPT_EXPOSE="$pick" ;;
      cidr)
        local sug; sug="$(lan_suggest)"; [[ -n "$sug" ]] && sug="$sug,100.64.0.0/10" || sug="100.64.0.0/10"
        [[ "$cur_expose" != local && "$cur_expose" != all && -n "$cur_expose" ]] && sug="$cur_expose"
        OPT_EXPOSE="$(ui_input "允許的來源網段" "逗號分隔的 IPv4 網段（例：192.168.1.0/24,100.64.0.0/10；100.64.0.0/10 是 Tailscale）。
下面預填的是這台主機目前所在的網段。" "$sug")" || return 1 ;;
    esac
  fi
  if [[ "$OPT_EXPOSE" != local && "$OPT_EXPOSE" != all ]]; then
    OPT_EXPOSE="${OPT_EXPOSE// /}"
    valid_cidrs "$OPT_EXPOSE" || { bad_opt "來源網段「$OPT_EXPOSE」看不懂（要逗號分隔的 IPv4 網段，例如 192.168.1.0/24）"; return 1; }
  fi
  # 連接埠被別人佔用？（自己的服務佔著沒關係）
  if ss -Hltn "sport = :$OPT_PORT" 2>/dev/null | grep -q . && ! port_is_ours "$OPT_PORT"; then
    bad_opt "連接埠 $OPT_PORT 已被其他程式佔用，請換一個。" || return 1
  fi
  return 0
}
expose_text() { case "$1" in local) echo "只限本機（ssh 通道）" ;; all) echo "對外開放：所有來源" ;; *) echo "對外開放：$1" ;; esac; }
mode_text() { [[ "$1" == personal ]] && echo "個人" || echo "共用"; }

# ---------------------------------------------------------------- 各功能畫面
do_install() {
  is_root || die "安裝要用 sudo 執行：sudo ./opskata"
  has_payload || die "這個檔案裡沒有程式本體（可能是從原始碼直接執行）。請用 scripts/build-installer.sh 產生的 opskata 檔。"
  if installed; then ui_yesno "已經安裝過" "這台已安裝 $TITLE $(rec VERSION)。要用目前這個檔案（$VERSION）重新安裝嗎？設定與練習紀錄會保留。" || return 0; fi
  score_env "$OPT_PORT"
  if (( SCORE_FAILS > 0 )); then local f; f="$(mktemp)"; printf '%s\n' "$SCORE_TEXT" > "$f"; ui_file "環境評分：不能安裝" "$f"; rm -f "$f"; return 1; fi
  MIGRATE=0
  if [[ -f "$LEGACY_UNIT" ]]; then
    ui_yesno "偵測到舊版" "這台有舊版（lab-portal，裝在 $(legacy_dir)，帳號 $(legacy_user)）。

安裝新版會：停用並移除舊版的背景服務與防火牆設定，把設定（連接埠等）和練習紀錄搬過來；開著的練習機會繼續由新版管理。
舊資料夾會保留，確認沒問題後可自行刪除。

繼續嗎？" || return 0
    MIGRATE=1
  fi
  ask_options || return 0
  ui_yesno "確認安裝" "版本：$VERSION
執行帳號：$RUN_USER
安裝模式：$(mode_text "$OPT_MODE")
連接埠：$OPT_PORT
誰可以連進來：$(expose_text "$OPT_EXPOSE")
$( (( MIGRATE )) && echo "舊版：停用並搬移設定與練習紀錄")

會放到：程式 $PREFIX、設定 $ETC、資料 $DATA、紀錄 $LOGDIR
缺 Multipass、Node.js 會用 snap 自動安裝；練習機的防火牆（只能連外網）會一起設定。
大約 3～5 分鐘。" || return 0
  local steps=("安裝 Multipass（缺才裝）|step_multipass" "安裝 Node.js（缺才裝）|step_node" "建立資料夾|step_dirs")
  (( MIGRATE )) && steps+=("停用舊版並搬移設定與紀錄|step_migrate")
  steps+=("放入程式|step_files" "寫入設定|step_config" "註冊背景服務|step_service" "練習機防火牆（只能連外網）|step_guard" "Multipass 崩潰自動恢復|step_mpguard" "紀錄檔自動分割|step_logrotate" "開啟連接埠|step_firewall" "啟動並確認網頁有回應|step_start" "安裝管理指令 opskata|step_command" "寫入安裝紀錄|step_record")
  run_steps "安裝 $TITLE" "${steps[@]}" || return 1
  rm -rf "$PREFIX.old"
  ui_msg "安裝完成" "$(usage_text)"
}

do_update() {
  is_root || die "更新要用 sudo 執行"
  installed || die "這台還沒安裝，請選「安裝」。"
  has_payload || die "這個檔案裡沒有程式本體。"
  local cur; cur="$(rec VERSION)"
  local note="目前版本：$cur
這個檔案：$VERSION"
  [[ "$cur" == "$VERSION" ]] && note+=$'\n\n'"版本相同，會用這個檔案重新放一次程式（修復被改壞的檔案時用）。"
  local tmp; tmp="$(mktemp -d)"; extract_payload "$tmp" >/dev/null 2>&1
  if [[ -f "$tmp/CHANGELOG.md" ]]; then note+=$'\n\n'"這一版的變更："$'\n'"$(awk '/^## /{n++} n==1' "$tmp/CHANGELOG.md" | head -n 15)"; fi
  rm -rf "$tmp"
  ui_yesno "更新" "$note

設定、練習紀錄都會保留；更新時網站會重啟幾秒，開著的練習機不受影響。" || return 0
  RUN_USER="$(rec RUN_USER)"; FW_USED="$(rec FIREWALL)"
  rm -rf "$PREFIX.old" # 上次失敗留下的舊備份：先清掉，失敗時才不會換回更舊的版本
  if ! run_steps "更新到 $VERSION" "放入新版程式|step_files" "更新背景服務|step_service" "更新練習機防火牆|step_guard" "更新 Multipass 崩潰自動恢復|step_mpguard" "紀錄檔自動分割|step_logrotate" "重啟並確認網頁有回應|step_start" "更新管理指令|step_command" "寫入安裝紀錄|step_record"; then
    if [[ -d "$PREFIX.old" ]]; then
      rm -rf "$PREFIX.failed"; mv "$PREFIX" "$PREFIX.failed"; mv "$PREFIX.old" "$PREFIX"; systemctl restart opskata
      ui_msg "已還原" "更新失敗，已換回原本的版本（$cur）並重啟。失敗的版本留在 $PREFIX.failed 供檢查。"
    fi
    return 1
  fi
  rm -rf "$PREFIX.old"
  ui_msg "更新完成" "已更新到 $VERSION。"
}

do_config() {
  is_root || die "改設定要用 sudo 執行"
  installed || die "這台還沒安裝。"
  local had_args=0; [[ -n "$OPT_PORT$OPT_MODE$OPT_EXPOSE" ]] && had_args=1
  if (( ! NONINT && ! had_args )); then
    local what
    what="$(ui_menu "設定" "目前：連接埠 $(cfg LAB_PORT)｜$(expose_text "$( [[ "$(cfg OPSKATA_EXPOSE)" == open ]] && { a="$(cfg OPSKATA_ALLOW)"; echo "${a:-all}"; } || echo local)")｜$(mode_text "$(cfg OPSKATA_MODE)")模式" port \
      port "連接埠" expose "誰可以連進來（對外開放）" mode "安裝模式（共用／個人）")" || return 0
    case "$what" in port) OPT_MODE="$(cfg OPSKATA_MODE)"; OPT_EXPOSE=keep ;; expose) OPT_MODE="$(cfg OPSKATA_MODE)"; OPT_PORT="$(cfg LAB_PORT)" ;; mode) OPT_PORT="$(cfg LAB_PORT)"; OPT_EXPOSE=keep ;; esac
  fi
  if [[ "$OPT_EXPOSE" == keep || -z "$OPT_EXPOSE" && $NONINT -eq 1 ]]; then
    if [[ "$(cfg OPSKATA_EXPOSE)" == open ]]; then OPT_EXPOSE="$(cfg OPSKATA_ALLOW)"; OPT_EXPOSE="${OPT_EXPOSE:-all}"; else OPT_EXPOSE=local; fi
  fi
  # 不互動、或指令有指定部分選項時：沒指定的沿用現值（選單裡選了哪一項，就只問那一項）
  if (( NONINT || had_args )); then OPT_PORT="${OPT_PORT:-$(cfg LAB_PORT)}"; OPT_MODE="${OPT_MODE:-$(cfg OPSKATA_MODE)}"; fi
  if (( NONINT || had_args )) && [[ -z "$OPT_EXPOSE" ]]; then
    if [[ "$(cfg OPSKATA_EXPOSE)" == open ]]; then OPT_EXPOSE="$(cfg OPSKATA_ALLOW)"; OPT_EXPOSE="${OPT_EXPOSE:-all}"; else OPT_EXPOSE=local; fi
  fi
  RUN_USER="$(rec RUN_USER)"; OPT_USER="$RUN_USER"
  ask_options || return 0
  ui_yesno "套用設定" "連接埠：$OPT_PORT
誰可以連進來：$(expose_text "$OPT_EXPOSE")
安裝模式：$(mode_text "$OPT_MODE")

套用時網站會重啟幾秒；舊的防火牆規則（帶 opskata 註記）會先關掉再依新設定開。" || return 0
  FW_USED="$(rec FIREWALL)"; KEEP_RECORD_VERSION=1
  run_steps "套用設定" "寫入設定|step_config" "調整連接埠防火牆|step_firewall" "重啟並確認網頁有回應|step_start" "寫入安裝紀錄|step_record" || return 1
  ui_msg "已套用" "$(usage_text)"
}

lab_vms() { mp list --format csv 2>/dev/null | awk -F, 'NR>1 && $1 ~ /^(lpvm|lptest)-/ {print $1}'; }
do_uninstall() {
  is_root || die "移除要用 sudo 執行"
  if ! installed && [[ ! -f "$UNIT" ]]; then ui_msg "移除" "這台沒有安裝 $TITLE。"; return 0; fi
  local level="$OPT_LEVEL"
  if [[ -z "$level" ]]; then
    level="$(ui_menu "移除" "要移除到什麼程度？下一步會列出會刪掉的東西再請你確認。" 1 \
      1 "只停用：停服務、拆防火牆設定；程式、設定、練習紀錄、練習機都保留" \
      2 "停用＋刪除所有練習機（程式、設定、紀錄保留，可再安裝）" \
      3 "全部清掉：練習機、程式、設定、練習紀錄、執行紀錄、管理指令")" || return 0
  fi
  [[ "$level" =~ ^[123]$ ]] || die "--level 只能是 1、2、3"
  local vms list
  vms="$(lab_vms)"
  list="會做的事：
- 停止並移除背景服務 opskata.service
- 移除練習機防火牆（opskata-vm-guard）、紀錄檔分割設定
- 移除 Multipass 崩潰自動恢復設定（opskata-mp-guard；不會重啟 Multipass）
- 關掉本程式開的連接埠防火牆規則（帶 opskata 註記的）"
  (( level >= 2 )) && list+=$'\n'"- 刪除練習機（$(echo "$vms" | grep -c . ) 台）：$(echo "$vms" | paste -sd, - | clip 200)"
  (( level >= 3 )) && list+=$'\n'"- 刪除 $PREFIX、$ETC、$DATA、$LOGDIR、$BIN（無法復原）"
  (( level == 1 )) && [[ -n "$vms" ]] && list+=$'\n\n'"注意：還有 $(echo "$vms" | grep -c .) 台練習機，服務停了就不會自動關機或刪除，會一直佔記憶體與硬碟。"
  ui_yesno "確認移除（等級 $level）" "$list" || return 0
  log "== 移除（等級 $level）"
  {
    systemctl disable --now opskata 2>/dev/null; rm -f "$UNIT"; systemctl daemon-reload
    [[ -x "$PREFIX/scripts/vm-guard.sh" ]] && "$PREFIX/scripts/vm-guard.sh" remove
    [[ -x "$PREFIX/scripts/mp-guard.sh" ]] && "$PREFIX/scripts/mp-guard.sh" remove
    [[ -x "$PREFIX/scripts/log-rotate.sh" ]] && "$PREFIX/scripts/log-rotate.sh" remove
    fw_close
    if (( level >= 2 )); then local v; for v in $vms; do mp delete --purge "$v"; done; fi
  } >> "$INSTALL_LOG" 2>&1
  local deps_msg=""
  if (( level >= 3 )); then
    local mp nd nf; mp="$(rec DEP_MULTIPASS)"; nd="$(rec DEP_NODE)"; nf="$(rec DEP_NFT)"
    rm -rf "$PREFIX" "$PREFIX.old" "$PREFIX.new" "$PREFIX.failed" "$ETC" "$DATA" "$LOGDIR"
    rm -f "$BIN"
    # 本程式裝的軟體：問過才移除
    if [[ "$mp" == 1 ]] && command -v multipass >/dev/null 2>&1; then
      local others; others="$(mp list --format csv 2>/dev/null | awk -F, 'NR>1{print $1}' | paste -sd, -)"
      if (( OPT_RMDEPS )) || { (( ! NONINT )) && ui_yesno "移除 Multipass？" "Multipass 是安裝 opskata 時一起裝的。移除它會刪掉這台「所有」Multipass 虛擬機${others:+（目前還有：$others）}。要移除嗎？"; }; then
        snap remove --purge multipass >/dev/null 2>&1 && deps_msg+="已移除 Multipass。"$'\n'
      fi
    fi
    if [[ "$nd" == 1 ]] && snap list node >/dev/null 2>&1; then
      if (( OPT_RMDEPS )) || { (( ! NONINT )) && ui_yesno "移除 Node.js？" "Node.js（snap）是安裝 opskata 時一起裝的，其他程式若有用到會受影響。要移除嗎？"; }; then
        snap remove node >/dev/null 2>&1 && deps_msg+="已移除 Node.js。"$'\n'
      fi
    fi
    if [[ "$nf" == 1 ]] && dpkg -s nftables >/dev/null 2>&1; then
      if (( OPT_RMDEPS )) || { (( ! NONINT )) && ui_yesno "移除 nftables？" "防火牆指令 nftables 是安裝 opskata 時補裝的（沒有啟用它的服務）。要移除嗎？"; }; then
        DEBIAN_FRONTEND=noninteractive apt-get remove -y -qq nftables >/dev/null 2>&1 && deps_msg+="已移除 nftables。"$'\n'
      fi
    fi
  fi
  case "$level" in
    1) ui_msg "已停用" "服務與防火牆設定已移除。程式、設定、練習紀錄都在；要恢復請選「安裝」。" ;;
    2) ui_msg "已停用並刪除練習機" "程式、設定、練習紀錄都在；要恢復請選「安裝」。" ;;
    3) ui_msg "已全部清掉" "${deps_msg}$([[ -e "$SELF" ]] && echo "這個安裝檔本身（$SELF）沒有刪，不需要的話自行刪除。")" ;;
  esac
}

usage_text() {
  local port expose allow names url_lines=""
  port="$(cfg LAB_PORT)"; port="${port:-$DEFAULT_PORT}"; expose="$(cfg OPSKATA_EXPOSE)"; allow="$(cfg OPSKATA_ALLOW)"
  local u; u="$(rec RUN_USER)"; u="${u:-<帳號>}"
  if [[ "$expose" == open ]]; then
    names="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9.]+$' | head -3)"
    local n; for n in $names; do url_lines+="  http://$n:$port/"$'\n'; done
    printf '%s' "【怎麼連】同一網路的電腦用瀏覽器打開：
${url_lines}  允許的來源：${allow:-所有來源}
  （沒有加密；只在信任的網路使用。網址用主機名稱時，要在設定裡重新套用一次讓網站認得它）"
  else
    printf '%s' "【怎麼連】網站只讓這台主機自己連。在你的電腦上開終端機執行（視窗開著別關）：
  ssh -N -L $port:127.0.0.1:$port <你的帳號>@<這台主機的位址>
  （<你的帳號> 是你登入這台主機用的帳號；這台安裝時用的是 $u）
然後用瀏覽器打開 http://localhost:$port/"
  fi
  printf '%s' "

【常用指令】
  sudo opskata                      管理選單（更新、狀態、設定、移除）
  sudo systemctl status opskata     服務狀態
  sudo tail -f $LOGDIR/server.log   即時看服務紀錄

【檔案位置】程式 $PREFIX｜設定 $CONFIG｜練習紀錄 $DATA｜紀錄 $LOGDIR

【第一次開練習機】要下載 Ubuntu 映像，約 5～10 分鐘；之後約 1～2 分鐘。
【練習機】閒置會自動關機、離開頁面會自動刪除；練習機只能連外網，連不到這台主機與區域網路。"
}
screen_usage() {
  local f; f="$(mktemp)"
  if installed; then usage_text > "$f"; else printf '%s\n' "還沒安裝。安裝後這裡會顯示連線方式與常用指令。

安裝：sudo ./opskata → 選「安裝」，或 sudo ./opskata install --yes（全部用預設值）" > "$f"; fi
  ui_file "使用方式" "$f"; rm -f "$f"
}

status_text() {
  if ! installed; then echo "還沒安裝。"; return; fi
  local port active mem disk vms errs
  port="$(cfg LAB_PORT)"
  active="$(systemctl is-active opskata 2>/dev/null)"
  mem="$(awk '/^MemAvailable:/{a=$2} /^MemTotal:/{t=$2} END{printf "可用 %d MB／共 %d MB", a/1024, t/1024}' /proc/meminfo)"
  disk="$(df -Ph /var/snap 2>/dev/null | awk 'NR==2{print "可用 "$4"／共 "$2}')"
  vms="$(mp list --format csv 2>/dev/null | awk -F, 'NR>1 && $1 ~ /^(lpvm|lptest)-/ {printf "  %s（%s）\n", $1, $2}')"
  errs="$(grep -aiE 'error|錯誤|失敗' "$LOGDIR/server.log" 2>/dev/null | tail -n 5 | clip 110)"
  local web="沒有回應"; curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:$port/api/labs" 2>/dev/null && web="正常"
  cat <<EOF
版本：$(rec VERSION)（這個安裝檔：$VERSION）
背景服務：$active｜網頁：$web｜連接埠 $port
練習機網路限制：$(if ! is_root; then systemctl is-active --quiet opskata-vm-guard 2>/dev/null && echo "服務執行中（規則內容要用 sudo opskata status 才看得到）" || echo "服務沒有執行（sudo systemctl restart opskata-vm-guard）"; elif systemctl is-active --quiet opskata-vm-guard 2>/dev/null && nft list table inet opskata_vmguard >/dev/null 2>&1; then echo 生效中; else echo "沒有生效（sudo systemctl restart opskata-vm-guard）"; fi)
Multipass 自動恢復：$(if "$PREFIX/scripts/mp-guard.sh" status >/dev/null 2>&1; then echo "生效中（崩潰後自動清掉殘留程序並重啟）"; else echo "沒有生效（sudo $PREFIX/scripts/mp-guard.sh install）"; fi)
安裝模式：$(mode_text "$(cfg OPSKATA_MODE)")｜$(expose_text "$( [[ "$(cfg OPSKATA_EXPOSE)" == open ]] && { a="$(cfg OPSKATA_ALLOW)"; echo "${a:-all}"; } || echo local)")
執行帳號：$(rec RUN_USER)｜安裝時間：$(rec INSTALLED_AT)
記憶體：$mem
硬碟（練習機所在）：$disk

開著的練習機：
${vms:-  （沒有）}

最近的錯誤紀錄（$LOGDIR/server.log）：
${errs:-  （沒有）}
EOF
}
screen_status() { local f; f="$(mktemp)"; status_text > "$f"; ui_file "狀態" "$f"; rm -f "$f"; }

about_text() {
  local st="未安裝"; installed && st="已安裝 $(rec VERSION)"
  cat <<EOF
$TITLE
$SLOGAN

版本：$VERSION（這台：$st）
授權：$LICENSE_NAME（可自由使用、修改、散布，但要保留原作者與授權聲明）
製作人：$AUTHOR
專案位置：$PROJECT_URL

Linux 系統管理的實機練習平台：選一道題目，自動開出真的 Linux 虛擬機，
故障或情境已預先埋好；在瀏覽器裡的終端機動手解題，按「驗證」自動批改。
EOF
}

main_menu() {
  ui_msg "歡迎" "$(about_text)"
  while true; do
    local items=()
    if installed; then
      items+=(update "更新（目前 $(rec VERSION) → 這個檔案 $VERSION）" status "狀態" score "環境評分" config "設定（連接埠、對外開放、安裝模式）" usage "使用方式" uninstall "移除" about "關於" quit "離開")
    else
      items+=(install "安裝" score "環境評分" usage "使用方式" about "關於" quit "離開")
    fi
    local c; c="$(ui_menu "$TITLE $VERSION" "$(installed && echo "這台已安裝 $(rec VERSION)，服務 $(systemctl is-active opskata 2>/dev/null)。" || echo "這台還沒安裝。")" "${items[0]}" "${items[@]}")" || break
    OPT_PORT=""; OPT_MODE=""; OPT_EXPOSE=""; OPT_LEVEL=""
    case "$c" in
      install) do_install ;; update) do_update ;; status) screen_status ;; score) screen_score ;;
      config) do_config ;; usage) screen_usage ;; uninstall) do_uninstall ;; about) ui_msg "關於" "$(about_text)" ;; quit) break ;;
    esac
  done
  clear 2>/dev/null || true
}

# ---------------------------------------------------------------- 進入點
CMD="${1:-}"
case "$CMD" in
  -h|--help|help) sed -n '2,10p' "$SELF" | sed 's/^# \{0,1\}//'; exit 0 ;;
  -v|--version|version) echo "$APP $VERSION"; exit 0 ;;
esac
[[ -n "$CMD" ]] && shift
while (( $# )); do
  case "$1" in
    --port|--mode|--expose|--user|--level) [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || { echo "參數 $1 後面要接一個值（用 --help 看用法）"; exit 2; } ;;
  esac
  case "$1" in
    -h|--help) sed -n '2,10p' "$SELF" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --port) OPT_PORT="${2:-}"; shift 2 ;;
    --mode) OPT_MODE="${2:-}"; shift 2 ;;
    --expose) OPT_EXPOSE="${2:-}"; shift 2 ;;
    --user) OPT_USER="${2:-}"; shift 2 ;;
    --level) OPT_LEVEL="${2:-}"; shift 2 ;;
    --remove-deps) OPT_RMDEPS=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    *) echo "看不懂的參數：$1（用 --help 看用法）"; exit 2 ;;
  esac
done
# 要改系統的功能需要 root：不是 root 就用 sudo 重新執行自己（保留是誰執行的）
case "$CMD" in
  ""|install|update|config|uninstall)
    if ! is_root; then exec sudo OPSKATA_RUN_USER="$(id -un)" bash "$SELF" ${CMD:+"$CMD"} ${OPT_PORT:+--port "$OPT_PORT"} ${OPT_MODE:+--mode "$OPT_MODE"} ${OPT_EXPOSE:+--expose "$OPT_EXPOSE"} ${OPT_USER:+--user "$OPT_USER"} ${OPT_LEVEL:+--level "$OPT_LEVEL"} $( (( OPT_RMDEPS )) && echo --remove-deps) $( (( ASSUME_YES )) && echo --yes); fi ;;
esac
# 會改系統的指令：加 --yes＝完全不互動（用參數與現有設定）；沒加就在終端機上問、確認
case "$CMD" in
  install|update|config|uninstall)
    if (( ASSUME_YES )); then NONINT=1
    elif [[ ! -t 0 ]]; then echo "沒有終端機可以詢問：請加 --yes（不互動執行），或直接在終端機執行。"; exit 2; fi ;;
esac
case "$CMD" in
  "") pick_ui; main_menu ;;
  install)
    pick_ui
    if (( NONINT )); then
      [[ -n "$OPT_PORT" ]] || OPT_PORT="$(cfg LAB_PORT)"; [[ -n "$OPT_PORT" ]] || OPT_PORT="$(legacy_port)"; OPT_PORT="${OPT_PORT:-$DEFAULT_PORT}"
      [[ -n "$OPT_MODE" ]] || OPT_MODE="$(cfg OPSKATA_MODE)"; OPT_MODE="${OPT_MODE:-shared}"
      # 沒指定就沿用現有設定（重裝不會把對外開放悄悄改回只限本機）；全新安裝預設只限本機
      if [[ -z "$OPT_EXPOSE" ]]; then
        if [[ "$(cfg OPSKATA_EXPOSE)" == open ]]; then OPT_EXPOSE="$(cfg OPSKATA_ALLOW)"; OPT_EXPOSE="${OPT_EXPOSE:-all}"; else OPT_EXPOSE=local; fi
      fi
    fi
    do_install ;;
  update) pick_ui; do_update ;;
  config) pick_ui; do_config ;;
  uninstall) pick_ui; (( NONINT )) && [[ -z "$OPT_LEVEL" ]] && { echo "不互動移除要指定 --level 1|2|3"; exit 2; }; do_uninstall ;;
  status) NONINT=1; pick_ui; status_text ;;
  score) NONINT=1; pick_ui; score_env "$OPT_PORT"; printf '%s\n' "$SCORE_TEXT"; (( SCORE_FAILS == 0 )) ;;
  usage) NONINT=1; pick_ui; installed && usage_text || echo "還沒安裝。"; echo ;;
  about) NONINT=1; pick_ui; about_text ;;
  *) echo "看不懂的指令：$CMD（用 --help 看用法）"; exit 2 ;;
esac
exit $?
