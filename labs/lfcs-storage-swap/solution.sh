#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_pdisk P_swf P_fsize P_pfile P_old
set -euo pipefail
mkswap -q /dev/loop10
swapon -p "$P_pdisk" /dev/loop10
echo "UUID=$(blkid -s UUID -o value /dev/loop10) none swap pri=$P_pdisk 0 0" >> /etc/fstab
fallocate -l "${P_fsize}M" "$P_swf"
chmod 600 "$P_swf"
mkswap -q "$P_swf"
swapon -p "$P_pfile" "$P_swf"
echo "$P_swf none swap pri=$P_pfile 0 0" >> /etc/fstab
swapoff "$P_old"
awk -v s="$P_old" '!($1 == s && $3 == "swap")' /etc/fstab > /etc/fstab.new && cat /etc/fstab.new > /etc/fstab && rm /etc/fstab.new
rm -f "$P_old"
systemctl daemon-reload
