#!/usr/bin/env bash
# 標準解答：自動測試用。以 root 執行；可變數字由後端加在最前面：P_tz P_ntp
set -euo pipefail
timedatectl set-timezone "$P_tz"
mkdir -p /etc/systemd/timesyncd.conf.d
printf '[Time]\nNTP=%s\n' "$P_ntp" > /etc/systemd/timesyncd.conf.d/ntp.conf
timedatectl set-ntp true
systemctl restart systemd-timesyncd
