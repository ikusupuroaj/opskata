#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_group P_staff P_contractor P_expire P_shared
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
in_group() { id -nG "$1" 2>/dev/null | tr ' ' '\n' | grep -qx "$2"; }
G=$P_group; A=$P_staff; B=$P_contractor; EXP=$P_expire; D=$P_shared

if getent group "$G" >/dev/null; then pass s1 "群組 $G 已存在"; else fail s1 "找不到群組 $G"; fi

if ! id "$A" >/dev/null 2>&1; then fail s2 "找不到使用者 $A"
else
  home=$(getent passwd "$A" | cut -d: -f6); sh=$(getent passwd "$A" | cut -d: -f7)
  if [[ ! -d "$home" ]]; then fail s2 "$A 沒有家目錄（$home 不存在）"
  elif [[ "$sh" != "/bin/bash" ]]; then fail s2 "$A 的 shell 是 $sh，應為 /bin/bash"
  elif ! in_group "$A" "$G"; then fail s2 "$A 還不是 $G 的成員"
  else pass s2 "$A 帳號、家目錄、shell 與群組都正確"; fi
fi

if ! id "$B" >/dev/null 2>&1; then fail s3 "找不到使用者 $B"
elif ! in_group "$B" "$G"; then fail s3 "$B 還不是 $G 的成員"
else
  exp=$(getent shadow "$B" | cut -d: -f8)
  want=$(( $(date -ud "$EXP" +%s) / 86400 ))
  if [[ "$exp" == "$want" ]]; then pass s3 "$B 已加入 $G，帳號到期日為 $EXP"
  else fail s3 "$B 的帳號到期日不是 $EXP（用 chage -l $B 檢查）"; fi
fi

if [[ ! -d "$D" ]]; then fail s4 "找不到 $D"
else
  got=$(stat -c '%U %G %a' "$D")
  if [[ "$got" == "root $G 2770" ]]; then pass s4 "$D 擁有者、群組與權限（2770）正確"
  else fail s4 "$D 目前是「$got」，應為「root $G 2770」"; fi
fi

f=$D/README.txt
if [[ ! -f "$f" ]]; then fail s5 "找不到 $f"
else
  got=$(stat -c '%U %G' "$f")
  if [[ "$got" == "$A $G" ]]; then pass s5 "README.txt 由 $A 建立，群組自動繼承為 $G"
  else fail s5 "README.txt 目前是「$got」，應為「$A $G」"; fi
fi
