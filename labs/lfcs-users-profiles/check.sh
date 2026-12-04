#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_var P_value P_script P_email P_skel P_user
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
V=$P_var; VAL=$P_value; F=/etc/profile.d/$P_script.sh; EM=$P_email; SK=$P_skel; U=$P_user
# 以某使用者開「登入式 shell」讀變數（會讀 /etc/profile 與 /etc/profile.d）
login_env() { runuser -l "$1" -c "printenv $2" 2>/dev/null </dev/null; }

if [[ ! -f "$F" ]]; then fail profile "找不到 $F"
else
  got=$(login_env ubuntu "$V")
  if [[ "$got" == "$VAL" ]]; then pass profile "使用者登入後 $V=$VAL（由 $F 設定）"
  else fail profile "$F 已存在，但 ubuntu 登入後 $V 是「${got:-沒有設定}」，應為 $VAL（有沒有寫 export？）"; fi
fi

if grep -Eq "^[[:space:]]*export[[:space:]]+SUPPORT_EMAIL=" /etc/environment 2>/dev/null; then
  fail environment "/etc/environment 不是 shell 腳本，不能寫 export"
elif grep -Eq "^[[:space:]]*SUPPORT_EMAIL=[\"']?${EM//./\\.}[\"']?[[:space:]]*$" /etc/environment 2>/dev/null; then
  if grep -Eq '^[[:space:]]*PATH=' /etc/environment; then pass environment "/etc/environment 已設定 SUPPORT_EMAIL=$EM"
  else fail environment "SUPPORT_EMAIL 已設定，但原本的 PATH 那行不見了，請補回"; fi
else fail environment "/etc/environment 裡沒有 SUPPORT_EMAIL=$EM"; fi

if [[ ! -f "/etc/skel/$SK" ]]; then fail skel "找不到 /etc/skel/$SK"
elif ! grep -qi "IT policy" "/etc/skel/$SK"; then fail skel "/etc/skel/$SK 的內容不對，應為：Read the IT policy before using this server."
else pass skel "/etc/skel/$SK 已就緒，新帳號會自動拿到"; fi

if ! id "$U" >/dev/null 2>&1; then fail newuser "找不到使用者 $U"
else
  home=$(getent passwd "$U" | cut -d: -f6)
  if [[ ! -f "$home/$SK" ]]; then fail newuser "$U 的家目錄（$home）裡沒有 $SK（要先放好 /etc/skel 再建帳號）"
  elif [[ "$(login_env "$U" "$V")" != "$VAL" ]]; then fail newuser "$U 登入後看不到 $V=$VAL"
  else pass newuser "$U 有 $SK，登入後也有 $V=$VAL"; fi
fi
