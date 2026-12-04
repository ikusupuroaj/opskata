#!/usr/bin/env bash
# 標準解答（在 node01 以 root 執行）：自動測試用。可變數字由後端加在最前面：P_share P_mnt P_exp P_nbdmnt
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq nfs-common nbd-client >/dev/null
mkdir -p "$P_mnt" "$P_nbdmnt"
echo "node02:/srv/nfs/$P_share $P_mnt nfs defaults,_netdev 0 0" >> /etc/fstab
systemctl daemon-reload
mount "$P_mnt"
modprobe nbd
# 模組剛載入時 udev 還在檢查新裝置，立刻連線會出現「nbd0 already in use」（2026-12-04 實測）
udevadm settle
nbd-client -N "$P_exp" node02 /dev/nbd0
mount -o ro /dev/nbd0 "$P_nbdmnt"
