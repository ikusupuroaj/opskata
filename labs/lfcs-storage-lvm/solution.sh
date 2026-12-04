#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_vg P_lv P_size P_mount
set -euo pipefail
pvcreate -q /dev/loop10 /dev/loop11
vgcreate -q "$P_vg" /dev/loop10 /dev/loop11
lvcreate -q -y -L "${P_size}M" -n "$P_lv" "$P_vg"
mkfs.ext4 -q "/dev/$P_vg/$P_lv"
mkdir -p "$P_mount"
echo "/dev/$P_vg/$P_lv $P_mount ext4 defaults 0 2" >> /etc/fstab
systemctl daemon-reload
mount "$P_mount"
lvextend -q -r -L +200M "$P_vg/$P_lv"
