#!/bin/bash
t=$(stat -c %C /srv/web/index.html 2>/dev/null | cut -d: -f3)
[ "$(getenforce)" = Enforcing ] && [ "$t" = httpd_sys_content_t ] && echo "PASS context 類型正確（enforcing）" || echo "FAIL context 類型是「${t:-沒有檔案}」，SELinux $(getenforce)"
