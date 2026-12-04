#!/usr/bin/env bash
# 標準解答：自動測試用。以 root 執行；可變數字由後端加在最前面：P_dir、P_bool
set -euo pipefail
sed -i 's/^SELINUX=.*/SELINUX=enforcing/' /etc/selinux/config
setenforce 1
semanage fcontext -a -t httpd_sys_content_t "$P_dir(/.*)?"
restorecon -Rv "$P_dir"
setsebool -P "$P_bool" on
