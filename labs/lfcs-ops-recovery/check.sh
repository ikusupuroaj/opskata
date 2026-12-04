#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_data P_file P_logs
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
D1=/dev/loop10; D2=/dev/loop11; DATA=$P_data; FILE=$P_file; LOGS=$P_logs

want=$(cat /var/lib/lab-seed/file.sha256 2>/dev/null)
t=$(blkid -p -o value -s TYPE $D1 2>/dev/null)
state=$(dumpe2fs -h $D1 2>/dev/null | sed -n 's/^Filesystem state:[[:space:]]*//p')
got=$(debugfs -R "cat /$FILE" $D1 2>/dev/null | sha256sum | cut -d' ' -f1)
if [[ "$t" != "ext4" ]]; then fail fsck "$D1 讀不到 ext4 檔案系統（主要 superblock 還是壞的）"
elif [[ "$state" != "clean" ]]; then fail fsck "$D1 的檔案系統狀態是「${state:-未知}」，還沒修好"
elif [[ -z "$want" || "$got" != "$want" ]]; then fail fsck "$D1 讀得到了，但 $FILE 不見或內容不同（不能重新格式化）"
else pass fsck "$D1 已修復，$FILE 內容完好"; fi

live_src() { local s; s=$(findmnt -n -o SOURCE --mountpoint "$1" 2>/dev/null | head -1); [[ -n "$s" ]] && readlink -f "$s"; }
in_fstab() { awk -v m="$1" '$1 !~ /^#/ && $2 == m' /etc/fstab | grep -c .; }

if [[ "$(live_src "$DATA")" != "$D1" ]]; then fail mount "重開機後 $DATA 沒有掛著 $D1"
elif (( $(in_fstab "$DATA") == 0 )); then fail mount "$DATA 有掛載，但 /etc/fstab 沒有這一行"
else pass mount "重開機後 $DATA 掛著 $D1"; fi

opts() { findmnt -n -o OPTIONS --mountpoint "$1" 2>/dev/null | head -1; }
o=$(opts "$LOGS")
if [[ "$(live_src "$LOGS")" != "$D2" ]]; then fail rw "$LOGS 沒有掛著 $D2"
elif [[ "$o" != rw,* && "$o" != rw ]]; then fail rw "$LOGS 還是唯讀（${o%%,*}）"
else pass rw "$LOGS 已可讀寫"; fi

ft=$(awk -v m="$LOGS" '$1 !~ /^#/ && $2 == m { print $3; exit }' /etc/fstab)
o=$(opts "$LOGS")
if [[ -z "$ft" ]]; then fail fstab "/etc/fstab 沒有 $LOGS 這一行"
elif [[ "$ft" != "ext4" && "$ft" != "auto" ]]; then fail fstab "/etc/fstab 裡 $LOGS 的類型寫成 $ft，磁碟實際是 ext4"
elif [[ "$(live_src "$LOGS")" != "$D2" ]]; then fail fstab "重開機後 $LOGS 沒有掛著 $D2"
elif [[ "$o" != rw,* && "$o" != rw ]]; then fail fstab "重開機後 $LOGS 是唯讀掛載（檢查 fstab 的掛載選項）"
else pass fstab "重開機後 $LOGS 以可讀寫方式掛著 $D2"; fi
