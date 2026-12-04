#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_writer P_unit P_datafile
set -euo pipefail
pid=$(pgrep -xo "$P_writer")
echo "$P_writer" > /opt/answers/io-process.txt
readlink "/proc/$pid/fd/"* 2>/dev/null | grep -Fx "$P_datafile" > /opt/answers/io-file.txt
unit=$(systemctl status "$pid" --no-pager | sed -n 1p | grep -o '[A-Za-z0-9_.-]*\.service')
systemctl disable --now "$unit"
