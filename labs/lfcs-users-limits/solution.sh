#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_group P_user1 P_user2 P_nproc P_nofile
set -euo pipefail
cat > "/etc/security/limits.d/$P_group.conf" <<CONF
@$P_group hard nproc $P_nproc
@$P_group soft nofile $P_nofile
@$P_group hard nofile $P_nofile
CONF
