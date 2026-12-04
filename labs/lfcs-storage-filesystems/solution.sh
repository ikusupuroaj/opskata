#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_label P_m1 P_opt P_m2
set -euo pipefail
mkfs.ext4 -q -L "$P_label" /dev/loop10
mkfs.xfs -q /dev/loop11
mkdir -p "$P_m1" "$P_m2"
echo "UUID=$(blkid -s UUID -o value /dev/loop10) $P_m1 ext4 defaults,$P_opt 0 2" >> /etc/fstab
echo "UUID=$(blkid -s UUID -o value /dev/loop11) $P_m2 xfs defaults,noatime 0 0" >> /etc/fstab
systemctl daemon-reload
mount -a
