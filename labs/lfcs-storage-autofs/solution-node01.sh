#!/usr/bin/env bash
# 標準解答（在 node01 以 root 執行）：自動測試用。可變數字由後端加在最前面：P_base P_a P_b P_t
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq autofs nfs-common >/dev/null
echo "$P_base /etc/auto.lab --timeout=$P_t" > /etc/auto.master.d/lab.autofs
echo '* -rw node02:/srv/nfs/&' > /etc/auto.lab
systemctl enable autofs
systemctl restart autofs
ls "$P_base/$P_a" >/dev/null
