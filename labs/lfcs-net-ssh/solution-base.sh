#!/usr/bin/env bash
# 標準解答（在 base 以 root 執行）：自動測試用。可變數字由後端加在最前面：P_user P_alias P_port
set -euo pipefail
U=$P_user
sudo -u ubuntu ssh -o BatchMode=yes node01 "sudo install -d -m 700 -o $U -g $U /home/$U/.ssh && sudo tee -a /home/$U/.ssh/authorized_keys >/dev/null && sudo chown $U:$U /home/$U/.ssh/authorized_keys && sudo chmod 600 /home/$U/.ssh/authorized_keys" < /home/ubuntu/.ssh/id_ed25519.pub
printf 'Host %s\n    HostName node01\n    User %s\n    Port %s\n' "$P_alias" "$U" "$P_port" >> /home/ubuntu/.ssh/config
chown ubuntu:ubuntu /home/ubuntu/.ssh/config
chmod 600 /home/ubuntu/.ssh/config
