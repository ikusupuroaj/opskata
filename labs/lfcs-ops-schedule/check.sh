#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_user P_hour P_minute P_timer P_every P_athour
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
U=$P_user; T=$P_timer; N=$P_every

# 1. cron：指定帳號自己的 crontab，分＝minute、時＝hour、其餘三欄 *
S="/usr/local/bin/$U-backup.sh"
lines=$(crontab -l -u "$U" 2>/dev/null | grep -v '^[[:space:]]*#' | grep -F "$S")
if [[ -z "$lines" ]]; then fail cron "$U 的 crontab 裡找不到 $S（root 的 crontab 或 /etc/crontab 不算）"
elif echo "$lines" | awk -v m="$P_minute" -v h="$P_hour" '$1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/ && $1+0==m+0 && $2+0==h+0 && $3=="*" && $4=="*" && $5=="*" {ok=1} END {exit !ok}'; then
  pass cron "$U 每天 $P_hour:$P_minute 執行備份"
else fail cron "$U 的 crontab 有這支腳本，但時間不是每天 $P_hour:$P_minute（分 時 * * *）"; fi

# 2. timer：已啟用、執行中，對應的服務執行指定腳本，OnCalendar 間隔＝every 分鐘
cal_gap_ok() { # 用 systemd-analyze 算接下來 3 次執行時間，間隔都要剛好 N 分鐘
  local cal=$1 prev="" t ok=1 n=0
  while read -r t; do
    t=$(date -d "$t" +%s 2>/dev/null) || return 1
    if [[ -n "$prev" ]] && (( t - prev != N * 60 )); then ok=0; fi
    prev=$t; n=$((n + 1))
  done < <(systemd-analyze calendar --iterations=3 "$cal" 2>/dev/null | awk -F': ' '/Next elapse:|Iteration #/ {split($2, a, " "); print a[2], a[3], a[4]}')
  (( n == 3 && ok == 1 ))
}
if ! systemctl cat "$T.timer" >/dev/null 2>&1; then fail timer "找不到 $T.timer"
elif [[ "$(systemctl is-enabled "$T.timer" 2>/dev/null)" != "enabled" ]]; then fail timer "$T.timer 沒有設成開機自動啟動（systemctl enable）"
elif ! systemctl is-active -q "$T.timer"; then fail timer "$T.timer 沒有在執行（重開機後）"
elif [[ "$(systemctl show -p ExecStart --value "$(systemctl show -p Unit --value "$T.timer")" 2>/dev/null)" != *"/usr/local/bin/$T.sh"* ]]; then fail timer "$T.timer 觸發的服務沒有執行 /usr/local/bin/$T.sh"
else
  cal=$(systemctl cat "$T.timer" 2>/dev/null | sed -n 's/^[[:space:]]*OnCalendar[[:space:]]*=[[:space:]]*//p' | tail -1)
  if [[ -z "$cal" ]]; then fail timer "$T.timer 沒有寫 OnCalendar（題目要求用日曆時間）"
  elif cal_gap_ok "$cal"; then pass timer "$T.timer 每 $N 分鐘執行，重開機後自動啟動"
  else fail timer "$T.timer 的 OnCalendar「$cal」不是每 $N 分鐘一次（用 systemd-analyze calendar 檢查）"; fi
fi

# 3. at：有一筆 root 的工作執行 notify-maint.sh，時間是明天 athour:00
# atq 一行：<編號> <星期> <月> <日> <時:分:秒> <年> <佇列> <擁有者>
found=""; other=""; notroot=""
tomorrow=$(date -d tomorrow +%F)
while read -r id dow mon day hms year q owner; do
  [[ -n "${id:-}" ]] || continue
  at -c "$id" 2>/dev/null | grep -q '/usr/local/bin/notify-maint.sh' || continue
  if [[ "$owner" != "root" ]]; then notroot=$id
  elif [[ "$hms" == "$P_athour:00:00" && "$(date -d "$mon $day $year" +%F 2>/dev/null)" == "$tomorrow" ]]; then found=$id
  else other="$year $mon $day $hms"; fi
done < <(atq 2>/dev/null)
if [[ -n "$found" ]]; then pass at "已排定明天 $P_athour:00 以 root 執行維護公告（at 工作 $found）"
elif [[ -n "$other" ]]; then fail at "有排 notify-maint.sh，但時間是 $other，應為明天（$tomorrow）$P_athour:00"
elif [[ -n "$notroot" ]]; then fail at "notify-maint.sh 的 at 工作不是 root 的（排程時要加 sudo）"
else fail at "at 佇列裡沒有執行 /usr/local/bin/notify-maint.sh 的工作（sudo atq）"; fi
