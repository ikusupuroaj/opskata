#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_mount P_size P_field
set -euo pipefail
mkdir -p "$P_mount"
echo "tmpfs $P_mount tmpfs size=${P_size}M 0 0" >> /etc/fstab
systemctl daemon-reload
mount "$P_mount"
mkdir -p /opt/answers
awk -v f="$P_field:" '$1 == f {print $2}' /proc/meminfo > /opt/answers/meminfo.txt
dev=$(ip route show default | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}')
cat "/sys/class/net/$dev/address" > /opt/answers/mac.txt
