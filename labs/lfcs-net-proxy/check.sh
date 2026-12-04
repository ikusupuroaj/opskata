#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_site P_p1 P_p2
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
S=$P_site

# 重開機後 nginx 與後端可能還在啟動：最多等 20 秒，等兩個後端直接連都有回應、80 埠也有回應
for _ in $(seq 20); do
  curl -sf -m 2 -o /dev/null "http://127.0.0.1:$P_p1/" && curl -sf -m 2 -o /dev/null "http://127.0.0.1:$P_p2/" \
    && curl -s -m 2 -o /dev/null http://127.0.0.1/ && break
  sleep 1
done
backends_ok=1
for p in "$P_p1" "$P_p2"; do curl -s -m 3 "http://127.0.0.1:$p/" | grep -q "$S backend" || backends_ok=0; done

first=$(curl -s -m 3 http://127.0.0.1/)
if ! systemctl is-active -q nginx; then fail proxy "nginx 沒有在執行（sudo nginx -t 看設定有沒有錯）"
elif [[ "$first" == *"$S backend "[ab]* ]]; then pass proxy "80 埠已轉給後端"
elif [[ "$first" == *"Welcome to nginx"* ]]; then fail proxy "80 埠還是 nginx 預設頁"
elif (( ! backends_ok )); then fail proxy "後端服務沒有回應（不要停掉 $S-a、$S-b）"
else fail proxy "80 埠的回應不是後端內容（curl -s http://127.0.0.1/ 看看）"; fi

seen=""
for _ in $(seq 6); do seen+=$(curl -s -m 3 http://127.0.0.1/ | grep -o "$S backend [ab]" | tail -c 2); done
if [[ "$(systemctl is-enabled nginx 2>/dev/null)" != "enabled" ]]; then fail balance "nginx 沒有設成開機自動啟動"
elif [[ "$seen" == *a* && "$seen" == *b* ]]; then pass balance "請求輪流分給兩個後端（重開機後）"
elif [[ -n "$seen" ]]; then fail balance "連續 6 次請求只到了 $S-${seen:0:1}，沒有輪流分給兩個後端"
else fail balance "80 埠沒有轉給後端（重開機後）"; fi
