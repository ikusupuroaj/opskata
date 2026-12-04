#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_swappiness P_conf P_dirty
set -euo pipefail
printf 'net.ipv4.ip_forward = 1\nvm.swappiness = %s\n' "$P_swappiness" > "/etc/sysctl.d/$P_conf"
sysctl -q -p "/etc/sysctl.d/$P_conf"
sysctl -q -w "vm.dirty_ratio=$P_dirty"
