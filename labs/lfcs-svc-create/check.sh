#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_app P_user P_broken P_bport
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
A=$P_app; U=$P_user; B=$P_broken; PORT=$P_bport
prop() { systemctl show -p "$2" --value "$1" 2>/dev/null; }

if [[ "$(prop "$A" LoadState)" != "loaded" ]]; then fail create "找不到 $A.service"
elif [[ "$(prop "$A" ExecStart)" != *"/usr/local/bin/$A"* ]]; then fail create "$A.service 的 ExecStart 不是 /usr/local/bin/$A"
elif [[ "$(systemctl is-enabled "$A" 2>/dev/null)" != "enabled" ]]; then fail create "$A 沒有設成開機自動啟動（systemctl enable）"
elif ! systemctl is-active -q "$A"; then fail create "$A 沒有在執行（重開機後）"
elif [[ "$(prop "$A" User)" != "$U" ]]; then fail create "$A 設定的執行帳號是「$(prop "$A" User)」，應為 $U"
elif [[ "$(ps -o user= -p "$(prop "$A" MainPID)" 2>/dev/null | tr -d ' ')" != "$U" ]]; then fail create "$A 的程序不是以 $U 身分執行"
elif [[ ! "$(prop "$A" Restart)" =~ ^(on-failure|on-abnormal|always)$ ]]; then fail create "$A 的 Restart 是「$(prop "$A" Restart)」，失敗時不會自動重啟（應為 on-failure）"
else pass create "$A 以 $U 執行、失敗自動重啟，重開機後自動啟動"; fi

if [[ "$(prop "$B" LoadState)" != "loaded" ]]; then fail fix "找不到 $B.service"
elif [[ "$(systemctl is-enabled "$B" 2>/dev/null)" != "enabled" ]]; then fail fix "$B 沒有設成開機自動啟動"
elif ! systemctl is-active -q "$B"; then fail fix "$B 沒有在執行（systemctl status $B 看原因）"
elif ! curl -s -m 5 "http://127.0.0.1:$PORT/" | grep -q "$B OK"; then fail fix "$B 在執行，但 127.0.0.1:$PORT 沒有正確回應"
else pass fix "$B 已修好，重開機後在 $PORT 埠正常回應"; fi
