#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_svc P_port P_hog
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
S=$P_svc; PORT=$P_port; H=$P_hog

if ! systemctl is-active -q "$S"; then fail service "$S 沒有在執行（systemctl status $S 看原因）"
elif [[ "$(systemctl is-enabled "$S" 2>/dev/null)" != "enabled" ]]; then fail service "$S 在執行，但沒有設成開機自動啟動"
elif ! curl -s -m 5 "http://127.0.0.1:$PORT/" | grep -q "$S OK"; then fail service "$S 在執行，但 127.0.0.1:$PORT 沒有正確回應"
else pass service "$S 正常執行、已設開機啟動，$PORT 埠有回應"; fi

f=/opt/answers/cpuhog.txt
if [[ ! -f "$f" ]]; then fail answer "找不到 $f"
elif [[ "$(tr -d '[:space:]' < "$f")" == "$H" ]]; then pass answer "答案正確：吃滿 CPU 的是 $H"
else fail answer "$f 的內容是「$(tr -d '[:space:]' < "$f")」，不是吃滿 CPU 的那個程序"; fi

if pgrep -x "$H" >/dev/null; then fail kill "吃滿 CPU 的程序還在執行"
else pass kill "吃滿 CPU 的程序已結束"; fi
