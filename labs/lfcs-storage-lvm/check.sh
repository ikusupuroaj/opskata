#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_vg P_lv P_size（單位 MB）P_mount
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
VG=$P_vg; LV=$P_lv; SIZE=$P_size; M=$P_mount; D1=/dev/loop10; D2=/dev/loop11
WANT=$((SIZE + 200))

missing=""; for d in $D1 $D2; do pvs "$d" >/dev/null 2>&1 || missing="$missing $d"; done
if [[ -z "$missing" ]]; then pass pv "$D1、$D2 都已是 PV"; else fail pv "還不是 PV：$missing"; fi

if ! vgs "$VG" >/dev/null 2>&1; then fail vg "找不到 VG $VG"
else
  members=$(pvs --noheadings -o pv_name -S vg_name="$VG" 2>/dev/null | tr -d ' ' | sort | tr '\n' ' ')
  if [[ "$members" == "$D1 $D2 " ]]; then pass vg "VG $VG 由 $D1、$D2 組成"
  else fail vg "VG $VG 的成員是「${members% }」，應為 $D1 與 $D2"; fi
fi

dev=/dev/$VG/$LV
if ! lvs "$VG/$LV" >/dev/null 2>&1; then fail lv "找不到 LV $VG/$LV"
else
  fs=$(blkid -o value -s TYPE "$dev" 2>/dev/null)
  if [[ "$fs" == "ext4" ]]; then pass lv "LV $VG/$LV 已建立並格式化為 ext4"
  else fail lv "LV $VG/$LV 的檔案系統是「${fs:-沒有}」，應為 ext4"; fi
fi

src=$(findmnt -n -o SOURCE --mountpoint "$M" 2>/dev/null | head -1)
if [[ -z "$src" ]]; then fail mount "$M 沒有掛載（重開機後）"
elif [[ ! -e "$dev" || "$(readlink -f "$src")" != "$(readlink -f "$dev")" ]]; then fail mount "$M 掛的是 $src，不是 $VG/$LV"
elif ! findmnt -s -n --mountpoint "$M" >/dev/null 2>&1; then fail mount "$M 有掛載，但 /etc/fstab 沒有這一筆"
else pass mount "重開機後 $M 仍掛著 $VG/$LV（已寫入 /etc/fstab）"; fi

if ! lvs "$VG/$LV" >/dev/null 2>&1; then fail extend "找不到 LV $VG/$LV"
else
  got=$(lvs --noheadings --units m --nosuffix -o lv_size "$VG/$LV" | tr -d ' ' | sed 's/[.,].*//')
  fsz=$(df -BM --output=size "$M" 2>/dev/null | tail -1 | tr -dc '0-9')
  if [[ "$got" != "$WANT" ]]; then fail extend "LV 大小是 ${got}M，應為 ${WANT}M（${SIZE}M 再加 200M）"
  elif ! findmnt -n --mountpoint "$M" >/dev/null 2>&1 || [[ -z "$fsz" ]]; then fail extend "LV 已是 ${WANT}M，但 $M 沒有掛載，無法確認檔案系統大小"
  elif (( fsz < WANT * 90 / 100 )); then fail extend "LV 已是 ${WANT}M，但檔案系統只有 ${fsz}M，還沒跟著擴大到整個 LV"
  else pass extend "LV 與檔案系統都已擴大到約 ${WANT}M（重開機後）"; fi
fi
