#!/usr/bin/env bash
# 驗收腳本（在 node01 執行）：只讀取狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_user P_uid P_group
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
U=$P_user; G=$P_group

local_user() { grep -q "^$U:" /etc/passwd; }
uid_of() { timeout 5 getent passwd "$U" 2>/dev/null | cut -d: -f3; }
# 重開機後 sssd 可能晚幾秒才連上 node02：整段等待最多約 30 秒（網站批改的總上限是 60 秒）
while [[ "$(uid_of)" != "$P_uid" ]] && (( SECONDS < 30 )); do sleep 2; done
got=$(uid_of)

if local_user; then fail lookup "/etc/passwd 裡有本機帳號 $U（題目要用 LDAP 帳號，不要自己建）"
elif [[ "$got" != "$P_uid" ]]; then fail lookup "getent passwd $U 查到的 UID 是「${got:-查不到}」，應為 $P_uid"
else pass lookup "查得到 LDAP 帳號 $U（UID $P_uid）"; fi

if grep -q "^$G:" /etc/group; then fail group "/etc/group 裡有本機群組 $G（題目要用 LDAP 群組）"
elif timeout 5 id -nG "$U" 2>/dev/null | tr ' ' '\n' | grep -qxF "$G"; then pass group "$U 屬於 LDAP 群組 $G"
else fail group "id $U 沒有列出群組 $G"; fi

h=/home/$U
if ! grep -qsE '^[^#]*pam_mkhomedir\.so' /etc/pam.d/*; then fail home "PAM 沒有設定自動建立家目錄（pam_mkhomedir）"
elif [[ ! -d "$h" ]]; then fail home "PAM 已設定，但 $h 還不存在（用 sudo su - $U 登入一次）"
elif [[ "$(stat -c %u "$h")" != "$P_uid" ]]; then fail home "$h 的擁有者 UID 是 $(stat -c %u "$h")，應為 $P_uid"
else pass home "登入時自動建立家目錄，$h 已建立"; fi

if ! systemctl is-enabled --quiet sssd 2>/dev/null; then fail persist "sssd 沒有設成開機自動啟動"
elif [[ "$got" == "$P_uid" ]] && ! local_user; then pass persist "重開機後仍查得到 LDAP 帳號 $U"
else fail persist "重開機後查不到 LDAP 帳號 $U"; fi
