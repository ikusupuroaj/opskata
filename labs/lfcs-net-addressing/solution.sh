#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_net P_dns P_domain P_host
set -euo pipefail
cat > /etc/netplan/60-ens4.yaml <<NETPLAN
network:
  version: 2
  ethernets:
    ens4:
      addresses:
        - 192.168.$P_net.11/24
        - "fd00:$P_net::11/64"
      nameservers:
        addresses: [$P_dns]
        search: [$P_domain]
NETPLAN
chmod 600 /etc/netplan/60-ens4.yaml
netplan apply
echo "192.168.$P_net.20 $P_host.$P_domain $P_host" >> /etc/hosts
for _ in $(seq 1 20); do ip -6 -o addr show dev ens4 | grep -q "fd00:$P_net::11/" && break; sleep 1; done
