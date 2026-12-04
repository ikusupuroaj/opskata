#!/usr/bin/env bash
# 驗收腳本（在 node01 執行）：只讀取狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_port
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
PORT=$P_port
fwd=$(sysctl -n net.ipv4.ip_forward 2>/dev/null)
if [[ "$fwd" == 1 ]]; then pass forward "IP 轉送已開啟"
else fail forward "net.ipv4.ip_forward 目前是 ${fwd:-未知}，應為 1"; fi

# 埠轉址要在核心做，不能在 node01 自己開一個服務聽這個埠
l=$(ss -ltnH "sport = :$PORT" 2>/dev/null)
if [[ -n "$l" ]]; then fail dnat "node01 上有程式在聽 $PORT 埠；題目要的是轉址規則，不是在本機開服務"
else pass dnat "node01 上沒有程式佔用 $PORT 埠"; fi

if [[ "$fwd" == 1 ]]; then pass persist "重開機後 IP 轉送仍開啟"
else fail persist "重開機後 IP 轉送是 ${fwd:-未知}（sysctl -w 只在當下有效，要寫進 /etc/sysctl.d/）"; fi
