#!/usr/bin/env bash
# 標準解答：自動測試用。以 root 執行；可變數字由後端加在最前面：P_user P_hour P_minute P_timer P_every P_athour
set -euo pipefail
echo "$P_minute $P_hour * * * /usr/local/bin/$P_user-backup.sh" | crontab -u "$P_user" -
cat > "/etc/systemd/system/$P_timer.service" <<UNIT
[Unit]
Description=$P_timer

[Service]
Type=oneshot
ExecStart=/usr/local/bin/$P_timer.sh
UNIT
cat > "/etc/systemd/system/$P_timer.timer" <<UNIT
[Unit]
Description=run $P_timer every $P_every minutes

[Timer]
OnCalendar=*:0/$P_every

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now "$P_timer.timer"
echo /usr/local/bin/notify-maint.sh | at "$P_athour:00" tomorrow
