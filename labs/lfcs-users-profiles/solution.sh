#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_var P_value P_script P_email P_skel P_user
set -euo pipefail
echo "export $P_var=$P_value" > "/etc/profile.d/$P_script.sh"
echo "SUPPORT_EMAIL=$P_email" >> /etc/environment
echo "Read the IT policy before using this server." > "/etc/skel/$P_skel"
useradd -m -s /bin/bash "$P_user"
