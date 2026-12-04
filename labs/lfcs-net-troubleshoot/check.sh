#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_site P_port P_wrong
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
NAME=$P_site.lab.internal; SVC=$P_site-web; PORT=$P_port

ip=$(getent hosts "$NAME" | awk '{print $1; exit}')
if [[ "$ip" == "127.0.0.1" ]]; then pass resolve "$NAME 解析為 127.0.0.1"
else fail resolve "$NAME 解析為「${ip:-查不到}」，應為 127.0.0.1"; fi

if ! systemctl is-active -q "$SVC"; then fail listen "$SVC 沒有在執行"
elif ! ss -ltnH "sport = :$PORT" | grep -q .; then fail listen "沒有程序在 TCP $PORT 監聽（ss -ltn 看看實際是哪個埠）"
elif [[ "$(grep -E '^PORT=' "/etc/default/$SVC" 2>/dev/null | tail -1 | cut -d= -f2)" != "$PORT" && "$(systemctl show -p ExecStart --value "$SVC")" != *" $PORT "* ]]; then
  fail listen "TCP $PORT 有人在聽，但不是 $SVC 的設定（重啟服務後會跑掉）"
else pass listen "$SVC 在 TCP $PORT 監聽"; fi

if ! command -v iptables >/dev/null; then
  fail connect "練習機沒有 iptables 指令（練習環境異常，請重建）"
elif iptables -S INPUT 2>/dev/null | grep -E -- "--dport $PORT( |$)" | grep -qE -- '-j (DROP|REJECT)'; then
  fail connect "防火牆 INPUT 還有擋 TCP $PORT 的規則（iptables -L INPUT -n --line-numbers）"
elif curl -s -m 5 "http://$NAME:$PORT/" | grep -q "$P_site OK"; then pass connect "curl http://$NAME:$PORT/ 可以拿到網頁"
else fail connect "防火牆規則已移除，但 curl http://$NAME:$PORT/ 還是拿不到網頁（前兩步都修好了嗎？）"; fi
