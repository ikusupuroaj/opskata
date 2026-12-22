#!/usr/bin/env bash
# 驗收腳本（在 base 執行）：只讀取狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_port
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
PORT=$P_port; MARK="LAB-N5 welcome from node02"
s() { sudo -u ubuntu ssh -o BatchMode=yes -o ConnectTimeout=5 node01 "$@" 2>/dev/null < /dev/null; }

dnat_ok() { curl -s --max-time 4 "http://node01:$PORT/" 2>/dev/null | grep -qF "$MARK"; }
# 連得上而且回應的是 node01（模擬考試會把主機改名成 q05-node01 之類，所以只比對結尾）
ssh_ok() { [[ "$(s hostname)" =~ (^|-)node01$ ]]; }
# 服務要在執行，而且仍對外聽 8000（改成只聽 127.0.0.1 不算「用防火牆擋」）
svc_up() { [[ "$(s systemctl is-active lab-admin)" == active ]] &&
  s ss -ltnH 'sport = :8000' | awk '{print $4}' | grep -qvE '^(127\.|\[::1\]|\[::ffff:127\.)'; }
blocked() { ! curl -s -o /dev/null --max-time 4 "http://node01:8000/" 2>/dev/null; }
block_ok() { ssh_ok && svc_up && blocked; }

if dnat_ok; then pass dnat "從 base 連 node01:$PORT 拿到 node02 的網頁"
elif curl -s --max-time 4 http://node02/ 2>/dev/null | grep -qF "$MARK"; then
  fail dnat "node02 的網頁正常，但連 node01:$PORT 拿不到它（檢查 DNAT、MASQUERADE 與 IP 轉送）"
else fail dnat "連 node01:$PORT 拿不到 node02 的網頁（node02 的網站本身也連不到）"; fi

if ! ssh_ok; then fail block "base 無法 ssh 到 node01（22 埠被擋了？）"
elif ! svc_up; then fail block "node01 的 lab-admin 沒在執行，或 8000 埠沒有對外聽（題目要求用防火牆擋，不是停掉或改動服務）"
elif ! blocked; then fail block "從 base 仍連得到 node01:8000"
else pass block "base 連不到 node01:8000，ssh 仍正常，服務仍在執行"; fi

# 重開機後服務可能晚幾秒才起來：最多再等 20 秒
all_ok() { dnat_ok && block_ok; }
ok=0; for _ in $(seq 1 10); do all_ok && { ok=1; break; }; sleep 2; done
if (( ok )); then pass persist "重開機後埠轉址與阻擋 8000 埠都還有效"
else fail persist "重開機後埠轉址或阻擋規則不在了（用指令臨時加的規則要存進設定檔並設成開機載入）"; fi
