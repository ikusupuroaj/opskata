#!/usr/bin/env bash
# 標準解答：自動測試用。以 root 執行。
set -euo pipefail
mkdir -p /srv/warmup
echo 'Hello LFCS' > /srv/warmup/hello.txt
chown ubuntu /srv/warmup/hello.txt
chmod 600 /srv/warmup/hello.txt
