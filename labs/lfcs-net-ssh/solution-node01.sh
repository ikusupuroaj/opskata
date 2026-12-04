#!/usr/bin/env bash
# 標準解答（在 node01 以 root 執行）：自動測試用。可變數字由後端加在最前面：P_user P_alias P_port
set -euo pipefail
printf 'Port 22\nPort %s\nPermitRootLogin no\nPasswordAuthentication no\n' "$P_port" > /etc/ssh/sshd_config.d/10-lab.conf
sshd -t
systemctl daemon-reload
# 重啟監聽：已建立的連線（包括執行這支腳本的連線）不會中斷
systemctl restart ssh.socket
for _ in $(seq 1 15); do ss -ltnH "sport = :$P_port" | grep -q . && break; sleep 1; done
ss -ltnH "sport = :$P_port" | grep -q .
