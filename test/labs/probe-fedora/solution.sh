#!/bin/bash
set -eu
mkdir -p /srv/web
echo hello > /srv/web/index.html
chcon -t httpd_sys_content_t /srv/web/index.html
