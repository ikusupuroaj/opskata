#!/usr/bin/env bash
# 標準解答（在 node01 以 root 執行）：自動測試用。可變數字由後端加在最前面：P_port
set -euo pipefail
N2=$(getent ahostsv4 node02 | awk 'NR==1{print $1}')
[[ -n $N2 ]] || { echo "找不到 node02 的位址" >&2; exit 1; }
echo 'net.ipv4.ip_forward = 1' > /etc/sysctl.d/60-ip-forward.conf
sysctl -p /etc/sysctl.d/60-ip-forward.conf
cat > /etc/nftables.conf <<NFT
#!/usr/sbin/nft -f
flush ruleset
table inet filter {
  chain input {
    type filter hook input priority filter; policy accept;
    tcp dport 8000 drop
  }
}
table ip nat {
  chain prerouting {
    type nat hook prerouting priority dstnat; policy accept;
    tcp dport $P_port dnat to $N2:80
  }
  chain postrouting {
    type nat hook postrouting priority srcnat; policy accept;
    ip daddr $N2 tcp dport 80 masquerade
  }
}
NFT
systemctl enable nftables
systemctl restart nftables
