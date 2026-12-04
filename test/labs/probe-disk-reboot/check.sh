#!/bin/bash
# 測試用驗收：runtime 只在執行中存在；lvm、mount 檢查 LVM 與開機掛載；nics 檢查額外網卡
[ -e /run/lab-probe ] && echo "PASS runtime 有 /run/lab-probe" || echo "FAIL runtime 沒有 /run/lab-probe"
lvs vgprobe/lvprobe >/dev/null 2>&1 && echo "PASS lvm 有 vgprobe/lvprobe" || echo "FAIL lvm 沒有 vgprobe/lvprobe"
findmnt -n /data >/dev/null 2>&1 && grep -q '^/dev/vgprobe/lvprobe' /etc/fstab && echo "PASS mount /data 已掛載且寫在 fstab" || echo "FAIL mount /data 沒有掛載或沒寫 fstab"
n=$(for i in ens4 ens5; do ip -o link show "$i" 2>/dev/null | grep -q '<[^>]*,UP' && echo "$i"; done | wc -l); [ "$n" = 2 ] && echo "PASS nics ens4、ens5 已啟用" || echo "FAIL nics 已啟用的額外網卡只有 $n 張"
