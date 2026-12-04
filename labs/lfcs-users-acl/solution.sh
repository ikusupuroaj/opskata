#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_dir P_user P_auditors P_file
set -euo pipefail
setfacl -m "u:$P_user:rwx" "$P_dir"
setfacl -m "g:$P_auditors:r-x" "$P_dir"
setfacl -d -m "u:$P_user:rwx" "$P_dir"
setfacl -m "u:$P_user:rw-" "$P_dir/$P_file"
setfacl -m "m::r--" "$P_dir/$P_file"
