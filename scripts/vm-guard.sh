#!/usr/bin/env bash
# opskata 維運修煉場：練習機網路限制（規則內容與設計見 scripts/vm-guard.nft）
# 用法（用一般帳號執行，需要時會詢問 sudo 密碼）：
#   scripts/vm-guard.sh install   安裝並立刻生效，開機自動載入（重複執行＝更新規則）
#   scripts/vm-guard.sh status    顯示是否生效、擋下的封包數
#   scripts/vm-guard.sh remove    移除（練習機恢復成可連主機與區域網路）
# 驗證：scripts/vm-guard-check.sh（開一台測試機實際往外連）
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$DIR/scripts/vm-guard.nft"
DST=/etc/opskata/vm-guard.nft
SERVICE=opskata-vm-guard
UNIT=/etc/systemd/system/$SERVICE.service
TABLE="inet opskata_vmguard"
# 舊版（名稱 lab-portal）留下的同功能設定：安裝新版或移除時一併清掉，避免兩張表重複
OLD_SERVICE=lab-portal-vm-guard; OLD_TABLE="inet lp_vmguard"; OLD_DST=/etc/lab-portal/vm-guard.nft

die() { printf '[失敗] %s\n' "$1" >&2; exit 1; }
SUDO=sudo
[[ "$(id -u)" -eq 0 ]] && SUDO=""
remove_old() {
  $SUDO systemctl disable --now "$OLD_SERVICE" 2>/dev/null || true
  $SUDO nft delete table $OLD_TABLE 2>/dev/null || true
  $SUDO rm -f "/etc/systemd/system/$OLD_SERVICE.service" "$OLD_DST"
}

case "${1:-}" in
  install)
    [[ -f "$SRC" ]] || die "找不到 $SRC"
    remove_old
    if ! command -v nft >/dev/null 2>&1; then
      # 只裝指令；不啟用 nftables 服務（它的預設設定檔會清掉主機所有防火牆規則）
      echo "補裝防火牆指令 nft（nftables 套件）…"
      $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nftables >/dev/null || die "安裝 nftables 套件失敗，請執行 sudo apt-get install nftables 看錯誤訊息。"
    fi
    if ! ip -o link show 2>/dev/null | awk -F': ' '{print $2}' | grep -q '^mpqemubr'; then
      echo "注意：找不到 Multipass 網橋（名稱 mpqemubr 開頭）。規則照樣安裝，但可能管不到練習機；"
      echo "      請在開過一次練習機後執行 scripts/vm-guard-check.sh 確認。"
    fi
    $SUDO nft -c -f "$SRC" || die "規則檔格式檢查沒過，沒有套用任何變更。"
    $SUDO install -D -m 0644 "$SRC" "$DST"
    $SUDO tee "$UNIT" >/dev/null <<EOF
[Unit]
Description=opskata 維運修煉場：限制練習機只能連外網
# 主機若啟用 nftables 服務，它重新載入時會清掉所有規則（含本表）：跟著它一起重啟，排在它後面重新套用
After=network-pre.target nftables.service ufw.service
PartOf=nftables.service
ReloadPropagatedFrom=nftables.service
Before=snap.multipass.multipassd.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$(command -v nft) -f $DST
ExecReload=$(command -v nft) -f $DST
ExecStop=-$(command -v nft) delete table $TABLE

[Install]
WantedBy=multi-user.target
EOF
    $SUDO systemctl daemon-reload
    $SUDO systemctl enable "$SERVICE" >/dev/null 2>&1
    $SUDO systemctl restart "$SERVICE"
    $SUDO nft list table $TABLE >/dev/null 2>&1 || die "規則沒有載入，請看 systemctl status $SERVICE"
    echo "已生效，開機會自動載入。驗證：scripts/vm-guard-check.sh"
    ;;
  status)
    if $SUDO nft list table $TABLE >/dev/null 2>&1; then
      echo "練習機網路限制：生效中"
      $SUDO nft list table $TABLE | grep -E "counter packets" | sed 's/^[[:space:]]*/  擋下：/'
    else
      echo "練習機網路限制：沒有生效"
      exit 1
    fi
    echo "開機自動載入：$(systemctl is-enabled "$SERVICE" 2>/dev/null || echo 未設定)"
    ;;
  remove)
    $SUDO systemctl disable --now "$SERVICE" 2>/dev/null || true
    $SUDO nft delete table $TABLE 2>/dev/null || true
    $SUDO rm -f "$UNIT" "$DST"
    remove_old
    $SUDO systemctl daemon-reload
    echo "已移除練習機網路限制。"
    ;;
  *)
    sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
