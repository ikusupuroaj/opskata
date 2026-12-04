#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_group P_staff P_contractor P_expire P_shared
set -euo pipefail
groupadd "$P_group"
useradd -m -s /bin/bash -G "$P_group" "$P_staff"
useradd -m -G "$P_group" "$P_contractor"
chage -E "$P_expire" "$P_contractor"
mkdir -p "$P_shared"
chgrp "$P_group" "$P_shared"
chmod 2770 "$P_shared"
sudo -u "$P_staff" touch "$P_shared/README.txt"
