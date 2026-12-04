#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_app P_user P_broken P_bport
set -euo pipefail
cat > "/etc/systemd/system/$P_app.service" <<UNIT
[Unit]
Description=$P_app

[Service]
ExecStart=/usr/local/bin/$P_app
User=$P_user
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
sed -i 's|/usr/bin/python |/usr/bin/python3 |' "/etc/systemd/system/$P_broken.service"
systemctl daemon-reload
systemctl enable --now "$P_app"
systemctl restart "$P_broken"
for _ in $(seq 20); do curl -s -m 2 "http://127.0.0.1:$P_bport/" >/dev/null && break; sleep 0.5; done
