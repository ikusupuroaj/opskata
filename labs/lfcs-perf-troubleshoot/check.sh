#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_batch P_nice P_mem
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
B=$P_batch; N=$P_nice; M=$P_mem
bpid=$(pgrep -xo "$B")

if [[ -z "$bpid" ]]; then fail renice "$B 不在執行了：它是正常工作，不能結束（請重建練習環境）"
else
  ni=$(ps -o ni= -p "$bpid" | tr -d ' ')
  if [[ "$ni" == "$N" ]]; then pass renice "$B 仍在執行，nice 值為 $N"
  else fail renice "$B 的 nice 值是 $ni，應為 $N"; fi
fi

f=/opt/answers/memhog.txt
if [[ ! -f "$f" ]]; then fail answer "找不到 $f"
elif [[ "$(tr -d '[:space:]' < "$f")" == "$M" ]]; then pass answer "答案正確：佔最多記憶體的是 $M"
else fail answer "$f 的內容是「$(tr -d '[:space:]' < "$f")」，不是佔最多記憶體的那個程序"; fi

if pgrep -x "$M" >/dev/null; then fail kill "佔用大量記憶體的程序還在執行"
elif [[ -z "$bpid" ]]; then fail kill "多餘的程序已結束，但 $B 也被結束了"
else pass kill "多餘的程序已結束，$B 仍在執行"; fi
