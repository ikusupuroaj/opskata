#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_svc P_user P_port P_mem P_cpu
set -euo pipefail
pid=$(systemctl show -p MainPID --value "$P_svc")
ps -o user= -p "$pid" | tr -d ' ' > /opt/answers/svc-user.txt
ss -ltnpH | grep "pid=$pid," | awk '{print $4}' | sed 's/.*://' | head -1 > /opt/answers/svc-port.txt
systemctl set-property "$P_svc" MemoryMax="${P_mem}M" CPUQuota="${P_cpu}%"
