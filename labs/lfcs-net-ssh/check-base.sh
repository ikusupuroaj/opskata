#!/usr/bin/env bash
# 驗收腳本（在 base 執行）：只讀取狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_user P_alias P_port
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
U=$P_user; A=$P_alias; PORT=$P_port
# 兩個名稱（或位址）是不是同一台：模擬考試會把主機改名（例如 q05-node02），學員寫新名稱、原名或位址都算對
ip4() { getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1 {print $1}'; }
same_host() { [[ "$1" == "$2" ]] || { local a b; a=$(ip4 "$1"); b=$(ip4 "$2"); [[ -n "$a" && "$a" == "$b" ]]; }; }
# 以 ubuntu 身分連線；驗收不寫入 known_hosts、不詢問主機金鑰，也不用密碼
s() { sudo -u ubuntu ssh -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "$@" 2>/dev/null < /dev/null; }

who=$(s -p 22 "$U@node01" whoami)
if [[ "$who" == "$U" ]]; then pass key "base 的 ubuntu 可以用金鑰登入 $U@node01"
else fail key "base 的 ubuntu 無法用金鑰登入 $U@node01（檢查 /home/$U/.ssh 的內容、擁有者與權限）"; fi

g=$(sudo -u ubuntu ssh -G "$A" 2>/dev/null)
gh=$(awk '$1 == "hostname" {print $2}' <<< "$g"); gu=$(awk '$1 == "user" {print $2}' <<< "$g"); gp=$(awk '$1 == "port" {print $2}' <<< "$g")
if ! same_host "$gh" node01 || [[ "$gu" != "$U" || "$gp" != "$PORT" ]]; then
  fail client "ssh $A 的設定是 主機 ${gh:-?}、帳號 ${gu:-?}、連接埠 ${gp:-?}，應為 node01、$U、$PORT（寫在 ~/.ssh/config）"
elif [[ "$(s "$A" whoami)" != "$U" ]]; then fail client "ssh $A 的設定正確，但連不上（$PORT 埠開了嗎？金鑰登入 $U 做好了嗎？）"
else pass client "ssh $A 以 $U 身分經 $PORT 埠登入 node01"; fi
