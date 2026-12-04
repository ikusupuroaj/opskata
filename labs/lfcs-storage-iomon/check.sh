#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_writer P_unit P_datafile
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
W=$P_writer; UNIT=$P_unit; DF=$P_datafile
ans() { tr -d '[:space:]' < "$1" 2>/dev/null; }

f=/opt/answers/io-process.txt
if [[ ! -f "$f" ]]; then fail process "找不到 $f"
elif [[ "$(ans "$f")" == "$W" ]]; then pass process "答案正確：大量寫入的是 $W"
else fail process "$f 的內容是「$(ans "$f")」，不是大量寫入的那個程序"; fi

f=/opt/answers/io-file.txt
if [[ ! -f "$f" ]]; then fail file "找不到 $f"
elif [[ "$(ans "$f")" == "$DF" ]]; then pass file "答案正確：它寫的是 $DF"
else fail file "$f 的內容是「$(ans "$f")」，不是它正在寫的檔案（要完整路徑）"; fi

if pgrep -x "$W" >/dev/null; then fail stop "寫入程序還在執行（重開機後）；如果是 kill 掉又回來，要從帶起它的服務下手"
elif systemctl is-enabled -q "$UNIT" 2>/dev/null; then fail stop "寫入程序目前沒在跑，但帶起它的服務仍設成開機自動啟動"
else pass stop "寫入程序已停止，重開機後也沒有回來"; fi
