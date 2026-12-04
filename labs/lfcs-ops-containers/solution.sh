#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_name P_port P_webdir P_engine
# P_engine 讓自動測試輪流用 docker 與 podman 解題，確認驗收兩套都認。
set -euo pipefail
"$P_engine" run -d --name "$P_name" --restart always -p "$P_port:80" \
  -v "$P_webdir:/usr/share/nginx/html:ro" docker.io/library/nginx:alpine
if [[ "$P_engine" == podman ]]; then systemctl enable podman-restart.service; fi
for i in $(seq 1 20); do curl -fs --max-time 2 "http://127.0.0.1:$P_port/" >/dev/null && break; sleep 1; done
