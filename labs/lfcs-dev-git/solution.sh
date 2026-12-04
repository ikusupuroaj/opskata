#!/usr/bin/env bash
# 標準解答：自動測試用。以 root 執行，實際操作切成 ubuntu；可變數字由後端加在最前面：P_repo P_branch P_ver P_email
set -euo pipefail
runuser -u ubuntu -- env HOME=/home/ubuntu bash -c '
  set -euo pipefail
  R=$1; B=$2; V=$3; E=$4
  cd ~
  git clone -q "/srv/git/$R.git"
  cd "$R"
  git config --global user.email "$E"
  git config --global user.name "Lab Dev"
  git switch -q -c "$B"
  sed -i "s/^version=.*/version=1.$V/" app.conf
  git commit -q -am "bump version to 1.$V"
  git push -q -u origin "$B"
  git switch -q main
  git merge -q "$B"
  git push -q origin main
' _ "$P_repo" "$P_branch" "$P_ver" "$P_email"
