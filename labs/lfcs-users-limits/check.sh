#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_group P_user1 P_user2 P_nproc P_nofile
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
G=$P_group; A=$P_user1; B=$P_user2; NP=$P_nproc; NF=$P_nofile
# 以某使用者開新的登入工作階段（runuser -l 會經過 PAM 的 pam_limits），讀出 ulimit
lim() { runuser -l "$1" -c "ulimit $2" 2>/dev/null </dev/null; }

if ! id "$A" >/dev/null 2>&1; then fail nproc "找不到使用者 $A（練習環境異常，請重建）"
else
  got=$(lim "$A" -Hu)
  if [[ "$got" == "$NP" ]]; then pass nproc "$A 登入後程序數硬上限為 $NP"
  else fail nproc "$A 登入後 ulimit -Hu 是「$got」，應為 $NP"; fi
fi

if ! id "$A" >/dev/null 2>&1; then fail nofile "找不到使用者 $A（練習環境異常，請重建）"
else
  s=$(lim "$A" -Sn); h=$(lim "$A" -Hn)
  if [[ "$s" == "$NF" && "$h" == "$NF" ]]; then pass nofile "$A 登入後開檔數軟、硬上限都是 $NF"
  else fail nofile "$A 登入後開檔數 soft=$s、hard=$h，兩者都應為 $NF"; fi
fi

if ! id "$B" >/dev/null 2>&1; then fail scope "找不到使用者 $B（練習環境異常，請重建）"
else
  bu=$(lim "$B" -Hu); bn=$(lim "$B" -Hn); uu=$(lim ubuntu -Hu); un=$(lim ubuntu -Hn)
  if [[ "$bu" != "$NP" || "$bn" != "$NF" ]]; then fail scope "$B（同群組）登入後是 nproc=$bu、nofile=$bn，應為 $NP、$NF（是不是只限制了單一使用者？）"
  elif ! grep -hsEq "^[[:space:]]*@$G[[:space:]]" /etc/security/limits.conf /etc/security/limits.d/*.conf; then fail scope "$A、$B 都有上限，但設定是逐一寫使用者名稱；題目要求對整個群組設定（@$G）"
  elif [[ "$uu" == "$NP" || "$un" == "$NF" ]]; then fail scope "不在 $G 的 ubuntu 也被限制了（nproc=$uu、nofile=$un），範圍太大"
  else pass scope "$G 的成員都套用上限，ubuntu 不受影響"; fi
fi
