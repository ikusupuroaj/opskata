#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_tz P_ntp
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }

cur=$(timedatectl show -p Timezone --value 2>/dev/null)
if [[ "$cur" == "$P_tz" ]]; then pass tz "時區是 $P_tz"
else fail tz "目前時區是「$cur」，不是 $P_tz"; fi

# 校時伺服器：timesyncd 的 NTP=（不含 FallbackNTP=），或 chrony 的 server／pool
ts_conf=$(cat /etc/systemd/timesyncd.conf /etc/systemd/timesyncd.conf.d/*.conf /run/systemd/timesyncd.conf.d/*.conf 2>/dev/null \
  | grep -E '^[[:space:]]*NTP[[:space:]]*=' | tail -1)
chrony_conf=$(cat /etc/chrony/chrony.conf /etc/chrony/conf.d/*.conf /etc/chrony/sources.d/*.sources 2>/dev/null \
  | grep -E '^[[:space:]]*(server|pool)[[:space:]]')
# 取出伺服器名稱逐一完整比對（避免 0.pool.ntp.org 被當成 pool.ntp.org）
names=$( { [[ -n "$ts_conf" ]] && tr -s ' \t' '\n' <<<"${ts_conf#*=}"; awk '{print $2}' <<<"$chrony_conf"; } 2>/dev/null)
if grep -qxF "$P_ntp" <<<"$names"; then pass ntp "校時伺服器已設成 $P_ntp"
elif [[ -n "$ts_conf" ]]; then fail ntp "timesyncd 的 NTP= 是「${ts_conf#*=}」，沒有 $P_ntp"
else fail ntp "設定檔裡沒有指定 $P_ntp（timesyncd 的 NTP= 或 chrony 的 server／pool；FallbackNTP 不算）"; fi

ntp_on=$(timedatectl show -p NTP --value 2>/dev/null)
svc=""
for u in systemd-timesyncd chrony chronyd; do systemctl is-active -q "$u" 2>/dev/null && { svc=$u; break; }; done
if [[ "$ntp_on" != "yes" ]]; then fail enable "自動校時沒有打開（timedatectl 的 NTP service 不是 active）"
elif [[ -z "$svc" ]]; then fail enable "沒有校時服務在執行（重開機後）"
elif [[ "$(systemctl is-enabled "$svc" 2>/dev/null)" != "enabled" ]]; then fail enable "$svc 在執行，但沒有設成開機自動啟動"
else pass enable "自動校時已打開，$svc 重開機後自動啟動"; fi
