#!/usr/bin/env bash
# opskata 維運修煉場：後端紀錄檔自動分割（用系統內建的 logrotate，每天檢查一次）
# 用法（需要時會詢問 sudo 密碼）：
#   scripts/log-rotate.sh install [紀錄檔資料夾]   設定：<資料夾>/*.log 超過 20 MB 就分割，留最近 5 份（舊的壓縮）
#                                                 資料夾預設 /var/log/opskata，擁有者就是寫紀錄的帳號
#   scripts/log-rotate.sh remove    移除設定
# 後端不用重啟：用 copytruncate（複製後清空原檔），後端繼續寫同一個檔案。
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONF=/etc/logrotate.d/opskata
OLD_CONF=/etc/logrotate.d/lab-portal   # 舊版名稱，安裝或移除時一併清掉
LOGDIR="${2:-/var/log/opskata}"
SUDO=sudo
[[ "$(id -u)" -eq 0 ]] && SUDO=""
die() { printf '[失敗] %s\n' "$1" >&2; exit 1; }

case "${1:-}" in
  install)
    command -v logrotate >/dev/null 2>&1 || die "缺少 logrotate，請執行 sudo apt-get install logrotate"
    if [[ "$LOGDIR" =~ [[:space:]] ]]; then die "路徑 $LOGDIR 含有空白，logrotate 設定無法處理。"; fi
    [[ -d "$LOGDIR" ]] || die "找不到紀錄檔資料夾 $LOGDIR"
    RUN_USER="$(stat -c %U "$LOGDIR")"; RUN_GROUP="$(stat -c %G "$LOGDIR")"
    tmp="$(mktemp)"
    cat > "$tmp" <<EOF
# opskata 維運修煉場後端紀錄（由 scripts/log-rotate.sh 產生）
$LOGDIR/*.log {
    su $RUN_USER $RUN_GROUP
    size 20M
    rotate 5
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
EOF
    # 用 root 檢查時，logrotate 會拒絕不屬於 root 的設定檔：先以 root 身分放到暫存位置再檢查
    CHECK=/etc/opskata/logrotate.check
    $SUDO install -D -o root -g root -m 0644 "$tmp" "$CHECK"
    rm -f "$tmp"
    if ! out="$($SUDO logrotate -d "$CHECK" 2>&1)" || grep -qiE '^error|ignoring' <<<"$out"; then
      $SUDO rm -f "$CHECK"
      echo "logrotate 的檢查訊息（最後幾行）："
      grep -iE 'error|ignoring|warning' <<<"$out" | grep -v 'debug mode' | tail -5 | sed 's/^/  /'
      die "logrotate 設定檢查沒過，沒有套用。"
    fi
    $SUDO mv -f "$CHECK" "$CONF"
    $SUDO rm -f "$OLD_CONF"
    echo "已設定紀錄檔自動分割（超過 20 MB 分割，留 5 份）：$CONF"
    ;;
  remove)
    $SUDO rm -f "$CONF" "$OLD_CONF"
    echo "已移除紀錄檔自動分割設定。"
    ;;
  *)
    sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
