#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_batch P_nice P_mem
set -euo pipefail
renice -n "$P_nice" -p "$(pgrep -xo "$P_batch")" >/dev/null
echo "$P_mem" > /opt/answers/memhog.txt
pkill -x "$P_mem"
for _ in $(seq 10); do pgrep -x "$P_mem" >/dev/null || break; sleep 0.5; done
