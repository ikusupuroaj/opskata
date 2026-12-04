#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_pdisk P_swf P_fsize P_pfile P_old
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
D=/dev/loop10; SWF=$P_swf; OLD=$P_old

# 使用中 swap 的優先順序（沒在使用就是空字串）
prio_of() { swapon --show=NAME,PRIO --noheadings 2>/dev/null | awk -v n="$1" '$1 == n { print $2; exit }'; }
# fstab 裡（非註解）第 1 欄是 $1 的 swap 行數
in_fstab() { awk -v s="$1" '$1 !~ /^#/ && $1 == s && $3 == "swap"' /etc/fstab | grep -c .; }

p=$(prio_of "$D")
if [[ -z "$p" ]]; then fail disk "重開機後 $D 沒有啟用為 swap（要寫進 /etc/fstab）"
elif [[ "$p" != "$P_pdisk" ]]; then fail disk "$D 已啟用，但優先順序是 $p，應為 $P_pdisk"
else pass disk "重開機後 $D 已啟用為 swap，優先順序 $P_pdisk"; fi

want=$((P_fsize * 1024 * 1024))
if [[ ! -f "$SWF" ]]; then fail file "找不到 swap 檔 $SWF"
else
  sz=$(stat -c %s "$SWF"); mode=$(stat -c %a "$SWF"); own=$(stat -c %U "$SWF"); pf=$(prio_of "$SWF")
  if (( sz < want * 95 / 100 || sz > want * 105 / 100 )); then fail file "$SWF 大小是 $((sz / 1048576)) MB，應為 $P_fsize MB"
  elif [[ "$mode" != "600" || "$own" != "root" ]]; then fail file "$SWF 的擁有者／權限是 $own／$mode，應為 root／600"
  elif [[ -z "$pf" ]]; then fail file "重開機後 $SWF 沒有啟用為 swap（要寫進 /etc/fstab）"
  elif [[ "$pf" != "$P_pfile" ]]; then fail file "$SWF 已啟用，但優先順序是 $pf，應為 $P_pfile"
  else pass file "重開機後 $SWF（$P_fsize MB、600）已啟用，優先順序 $P_pfile"; fi
fi

if [[ -n "$(prio_of "$OLD")" ]]; then fail remove "$OLD 還在使用中"
elif (( $(in_fstab "$OLD") > 0 )); then fail remove "$OLD 已停用，但 /etc/fstab 還有它的設定"
elif [[ -e "$OLD" ]]; then fail remove "$OLD 已停用並移出 fstab，但檔案還在"
else pass remove "$OLD 已停用、移出 fstab 並刪除"; fi
