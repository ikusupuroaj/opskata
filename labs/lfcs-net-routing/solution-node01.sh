#!/usr/bin/env bash
# 標準解答（在 node01 以 root 執行）：自動測試用。可變數字由後端加在最前面：P_n P_y
set -euo pipefail
cat > /etc/netplan/60-ens4.yaml <<NETPLAN
network:
  version: 2
  ethernets:
    ens4:
      addresses: [192.168.$P_n.11/24]
      routes:
        - to: 172.$P_y.0.0/24
          via: 192.168.$P_n.12
NETPLAN
chmod 600 /etc/netplan/60-ens4.yaml
netplan apply
for _ in $(seq 1 15); do ping -c 1 -W 1 "172.$P_y.0.1" >/dev/null 2>&1 && break; sleep 1; done
