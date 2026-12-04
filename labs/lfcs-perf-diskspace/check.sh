#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_app P_old
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
M=/srv/$P_app; SVC=$P_app-worker; DB=$M/data/$P_app.db; OLD=$M/logs/$P_old

ans=$(head -1 /opt/answers/biggest.txt 2>/dev/null | tr -d '[:space:]')
if [[ -z "$ans" ]]; then fail biggest "/opt/answers/biggest.txt 沒有內容"
elif [[ "$ans" == "$OLD" ]]; then pass biggest "最大的檔案是 $OLD"
else fail biggest "寫的是「$ans」，不是 $M 裡最大的檔案（要寫完整路徑）"; fi

# 被程式開著、但已刪除的檔案（在 $M 底下）佔用的總位元組
held=0
while IFS= read -r fd; do
  s=$(stat -L -c %s "$fd" 2>/dev/null || echo 0); held=$((held + s))
done < <(find /proc/[0-9]*/fd -lname "$M/* (deleted)" 2>/dev/null)
if ! systemctl is-active --quiet "$SVC"; then fail holder "$SVC 服務沒有在執行（要讓它繼續執行）"
elif (( held > 1048576 )); then fail holder "還有 $((held / 1048576)) MB 是已刪除、但仍被程式開著的檔案"
else pass holder "已刪除檔案的空間已收回，$SVC 仍在執行"; fi

want=$(cat /var/lib/lab-seed/db.sha256 2>/dev/null)
pct=$(df --output=pcent "$M" 2>/dev/null | tail -1 | tr -dc '0-9')
if [[ ! -f "$DB" ]]; then fail space "資料庫檔 $DB 不見了"
elif [[ -z "$want" || "$(sha256sum "$DB" | cut -d' ' -f1)" != "$want" ]]; then fail space "資料庫檔 $DB 的內容被改了"
elif ! findmnt -n --mountpoint "$M" >/dev/null 2>&1; then fail space "$M 沒有掛載"
elif (( pct > 30 )); then fail space "$M 使用率 ${pct}%，要降到 30% 以下"
else pass space "$M 使用率 ${pct}%，資料庫檔完好"; fi
