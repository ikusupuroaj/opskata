#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_repo P_branch P_ver P_email
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
B=$P_branch; V="version=1.$P_ver"
BARE="/srv/git/$P_repo.git"; W="/home/ubuntu/$P_repo"
# 以 ubuntu 身分讀（儲存庫屬於 ubuntu，root 直接讀會被 git 的擁有者檢查擋下）
ug() { (cd / && runuser -u ubuntu -- env HOME=/home/ubuntu git "$@" 2>/dev/null); }

url=$(ug -C "$W" config --get remote.origin.url)
if [[ ! -d "$W/.git" ]]; then fail clone "找不到 $W（要 clone 成一般工作目錄，不是 bare）"
elif [[ "$(stat -c %U "$W/.git")" != "ubuntu" ]]; then fail clone "$W 的擁有者不是 ubuntu（clone 時不要加 sudo）"
elif [[ "$(realpath -m "${url#file://}")" != "$BARE" ]]; then fail clone "$W 的 origin 是「$url」，不是 $BARE"
else pass clone "已 clone 到 $W"; fi

tip=$(ug --git-dir="$BARE" rev-parse --verify -q "refs/heads/$B")
if [[ -z "$tip" ]]; then fail branch "中央儲存庫沒有 $B 分支（要 git push origin $B）"
elif ! ug --git-dir="$BARE" show "$B:app.conf" | grep -qx "$V"; then fail branch "中央儲存庫的 $B 分支裡，app.conf 不是 $V"
elif [[ "$(ug --git-dir="$BARE" log -1 --format=%ae "$B")" != "$P_email" ]]; then fail branch "$B 最新提交的 email 是「$(ug --git-dir="$BARE" log -1 --format=%ae "$B")」，不是 $P_email"
else pass branch "$B 分支已推回，版本 1.$P_ver、提交者 $P_email"; fi

if ! ug --git-dir="$BARE" show "main:app.conf" | grep -qx "$V"; then fail merge "中央儲存庫的 main 裡 app.conf 還不是 $V（合併後要 git push origin main）"
elif [[ -z "$tip" ]] || ! ug --git-dir="$BARE" merge-base --is-ancestor "$tip" main; then fail merge "main 沒有包含 $B 分支的提交（要用 git merge，不是在 main 上另外改）"
else pass merge "$B 已合併進 main 並推回"; fi
