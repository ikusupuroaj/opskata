#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_label P_m1 P_opt P_m2
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
D1=/dev/loop10; D2=/dev/loop11; LABEL=$P_label; M1=$P_m1; OPT=$P_opt; M2=$P_m2

bk() { blkid -p -o value -s "$2" "$1" 2>/dev/null; }

t=$(bk $D1 TYPE); l=$(bk $D1 LABEL)
if [[ "$t" != "ext4" ]]; then fail ext4 "$D1 的檔案系統是「${t:-沒有}」，應為 ext4"
elif [[ "$l" != "$LABEL" ]]; then fail ext4 "$D1 是 ext4，但標籤是「${l:-沒有}」，應為 $LABEL"
else pass ext4 "$D1 是 ext4，標籤 $LABEL"; fi

t2=$(bk $D2 TYPE)
if [[ "$t2" == "xfs" ]]; then pass xfs "$D2 是 xfs"
else fail xfs "$D2 的檔案系統是「${t2:-沒有}」，應為 xfs"; fi

# fstab 裡掛載點為 $1 的那一行的第 N 欄（略過註解）
fstab_field() { awk -v m="$1" -v n="$2" '$1 !~ /^#/ { p = $2; sub(/\/+$/, "", p); if (p == m) { v = $n; gsub(/"/, "", v); print v; exit } }' /etc/fstab; }
# 目前掛載在 $1 的裝置（實際路徑）與選項
live_src() { local s; s=$(findmnt -n -o SOURCE --mountpoint "$1" 2>/dev/null | head -1); [[ -n "$s" ]] && readlink -f "$s"; }
has_opt() { findmnt -n -o OPTIONS --mountpoint "$1" 2>/dev/null | head -1 | tr ',' '\n' | grep -qxF "$2"; }

uuid1=$(bk $D1 UUID); spec=$(fstab_field "$M1" 1)
if [[ -z "$spec" ]]; then fail uuid "/etc/fstab 沒有掛載點 $M1 的設定"
elif [[ -z "$uuid1" || "$spec" != "UUID=$uuid1" ]]; then fail uuid "/etc/fstab 裡 $M1 的裝置寫成「$spec」，應寫 UUID=（$D1 目前的 UUID）"
elif [[ "$(live_src "$M1")" != "$D1" ]]; then fail uuid "重開機後 $M1 沒有掛著 $D1"
elif ! has_opt "$M1" "$OPT"; then fail uuid "重開機後 $M1 已掛上，但掛載選項沒有 $OPT"
else pass uuid "重開機後 $M1 以 UUID 掛著 $D1，選項含 $OPT"; fi

if [[ -z "$(fstab_field "$M2" 1)" ]]; then fail xfsmount "/etc/fstab 沒有掛載點 $M2 的設定"
elif [[ "$(live_src "$M2")" != "$D2" ]]; then fail xfsmount "重開機後 $M2 沒有掛著 $D2"
elif [[ "$(findmnt -n -o FSTYPE --mountpoint "$M2" | head -1)" != "xfs" ]]; then fail xfsmount "$M2 掛的不是 xfs"
elif ! has_opt "$M2" noatime; then fail xfsmount "重開機後 $M2 已掛上，但掛載選項沒有 noatime"
else pass xfsmount "重開機後 $M2 掛著 xfs，選項含 noatime"; fi
