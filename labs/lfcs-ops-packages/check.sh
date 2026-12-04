#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_pkg P_hold P_tamper
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
# 狀態第一個字是想要的動作（install，鎖定後變成 hold），後兩個字是 ok installed
installed() { [[ "$(dpkg-query -W -f='${Status}' "$1" 2>/dev/null)" =~ ^(install|hold)\ ok\ installed$ ]]; }

if installed "$P_pkg"; then pass install "$P_pkg 已安裝"
else fail install "$P_pkg 沒有安裝（dpkg -l $P_pkg）"; fi

if ! installed "$P_hold"; then fail hold "$P_hold 不在已安裝狀態（不要移除它）"
elif apt-mark showhold 2>/dev/null | grep -qx "$P_hold"; then pass hold "$P_hold 已鎖定，不會被升級"
else fail hold "$P_hold 沒有設成 hold（apt-mark showhold 看不到）"; fi

ans=$(tr -d '[:space:]' < /opt/answers/tampered.txt 2>/dev/null)
if [[ -z "$ans" ]]; then fail verify "/opt/answers/tampered.txt 沒有內容"
elif [[ "$ans" != "$P_tamper" ]]; then fail verify "答案檔寫的是「$ans」，不是被改過檔案的那個套件"
elif dpkg -V "$P_tamper" 2>/dev/null | grep -q '^..5'; then fail verify "套件找對了，但被改過的檔案還沒恢復（重新安裝後 dpkg -V $P_tamper 應該沒有內容不符）"
else pass verify "找出 $P_tamper 並已恢復原檔"; fi
