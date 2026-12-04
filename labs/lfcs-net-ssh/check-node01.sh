#!/usr/bin/env bash
# 驗收腳本（在 node01 執行）：只讀取狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_user P_alias P_port
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
PORT=$P_port
listen() { ss -ltnH "sport = :$1" 2>/dev/null | grep -q .; }
# 重開機後 ssh.socket 可能晚一點才開始監聽：最多再等 10 秒
for _ in $(seq 1 10); do listen 22 && listen "$PORT" && break; sleep 1; done
if ! listen 22; then fail port "node01 沒有在聽 22 埠"
elif ! listen "$PORT"; then fail port "node01 沒有在聽 $PORT 埠（Ubuntu 24.04 改 Port 後要 daemon-reload 並重啟 ssh.socket）"
else pass port "node01 的 sshd 同時聽 22 與 $PORT 埠"; fi

t=$(sshd -T 2>/dev/null)
root=$(awk '$1 == "permitrootlogin" {print $2}' <<< "$t"); pw=$(awk '$1 == "passwordauthentication" {print $2}' <<< "$t")
if [[ -z "$t" ]]; then fail harden "sshd -T 無法讀出設定（設定檔有語法錯誤？用 sudo sshd -t 檢查）"
elif [[ "$root" != "no" ]]; then fail harden "PermitRootLogin 實際是 ${root:-?}，應為 no"
elif [[ "$pw" != "no" ]]; then fail harden "PasswordAuthentication 實際是 ${pw:-?}，應為 no（看看 /etc/ssh/sshd_config.d/ 裡有沒有別的檔案先寫了 yes）"
else pass harden "sshd 實際生效：PermitRootLogin no、PasswordAuthentication no"; fi
