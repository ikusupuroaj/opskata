#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_mount P_size（單位 MB）P_field
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
M=$P_mount; SIZE=$P_size; FIELD=$P_field; ANS=/opt/answers

fstype=$(findmnt -n -o FSTYPE --mountpoint "$M" 2>/dev/null | tail -1)
if [[ -z "$fstype" ]]; then fail tmpfs "$M 沒有掛載（重開機後）"
elif [[ "$fstype" != "tmpfs" ]]; then fail tmpfs "$M 掛的是 $fstype，應為 tmpfs"
elif ! awk -v m="$M" '$1 !~ /^#/ && ($2 == m || $2 == m "/") && $3 == "tmpfs" {f = 1} END {exit !f}' /etc/fstab; then fail tmpfs "$M 有掛 tmpfs，但 /etc/fstab 沒有這一筆（重開機後會消失）"
else
  kb=$(findmnt -n -o OPTIONS --mountpoint "$M" | tail -1 | tr ',' '\n' | sed -n 's/^size=\([0-9]*\)k$/\1/p')
  if [[ "$kb" == "$((SIZE * 1024))" ]]; then pass tmpfs "重開機後 $M 仍掛著 ${SIZE}M 的 tmpfs（已寫入 /etc/fstab）"
  else fail tmpfs "$M 的 tmpfs 大小是 ${kb:-未指定}k，應為 ${SIZE}M（$((SIZE * 1024))k）"; fi
fi

want=$(awk -v f="$FIELD:" '$1 == f {print $2}' /proc/meminfo)
if [[ ! -f "$ANS/meminfo.txt" ]]; then fail proc "找不到 $ANS/meminfo.txt"
else
  got=$(tr -dc '0-9' < "$ANS/meminfo.txt")
  if [[ "$got" == "$want" ]]; then pass proc "$FIELD = $want kB，答案正確"
  else fail proc "$ANS/meminfo.txt 的數字是「$got」，和 /proc/meminfo 的 $FIELD 不符"; fi
fi

dev=$(ip route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}')
mac=$(cat "/sys/class/net/$dev/address" 2>/dev/null)
if [[ ! -f "$ANS/mac.txt" ]]; then fail sys "找不到 $ANS/mac.txt"
elif [[ -z "$mac" ]]; then fail sys "練習機找不到預設路由的網卡（練習環境異常，請重建）"
elif [[ "$(tr -d '[:space:]' < "$ANS/mac.txt" | tr 'A-F' 'a-f')" == "$mac" ]]; then pass sys "$dev 的 MAC 位址 $mac，答案正確"
else fail sys "$ANS/mac.txt 的內容不是預設路由網卡（$dev）的 MAC 位址"; fi
