#!/usr/bin/env bash
# 標準解答：自動測試用。以 root 執行；可變數字由後端加在最前面：P_pkg P_hold P_tamper
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q "$P_pkg"
apt-mark hold "$P_hold"
# 照學員的做法找：不直接用 $P_tamper，從 dpkg -V 的結果反查
f=$({ dpkg -V 2>/dev/null || true; } | awk '$1 ~ /^..5/ && $2 != "c" {print $NF}' | head -1)
p=$(dpkg -S "$f" | cut -d: -f1)
echo "$p" > /opt/answers/tampered.txt
apt-get install -y -q --reinstall "$p"
