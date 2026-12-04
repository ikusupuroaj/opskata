#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_ip
set -euo pipefail
cat > /etc/netplan/60-bond0.yaml <<NETPLAN
network:
  version: 2
  ethernets:
    ens4:
      dhcp4: false
    ens5:
      dhcp4: false
  bonds:
    bond0:
      interfaces: [ens4, ens5]
      addresses: [$P_ip/24]
      parameters:
        mode: active-backup
NETPLAN
chmod 600 /etc/netplan/60-bond0.yaml
netplan apply
for _ in $(seq 1 20); do ip -4 -o addr show dev bond0 2>/dev/null | grep -q "$P_ip/" && break; sleep 1; done
