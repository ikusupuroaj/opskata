#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_dir P_user P_auditors P_file
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
D=$P_dir; U=$P_user; G=$P_auditors; F=$P_dir/$P_file
# getfacl：-c 不印檔頭、-p 保留絕對路徑、-E 不印 #effective 註解
acl() { getfacl -cpE "$@" 2>/dev/null; }
has() { grep -qx "$2" <<<"$1"; }

if ! command -v getfacl >/dev/null; then
  for s in user group default mask; do fail $s "練習機沒有 getfacl（acl 套件），請重建練習環境"; done
  exit 0
fi
if [[ ! -d "$D" ]]; then
  for s in user group default mask; do fail $s "找不到 $D（練習環境異常，請重建）"; done
  exit 0
fi
A=$(acl "$D"); base=$(stat -c '%U:%G' "$D")
# 有 ACL 時 stat 的群組權限位其實是遮罩，所以基本權限改看 getfacl 的 user:: / group:: / other::
basic="$(grep -E '^(user|group|other)::' <<<"$A" | tr '\n' ' ')"

if ! has "$A" "user:$U:rwx"; then fail user "$D 的 ACL 沒有 user:$U:rwx（用 getfacl $D 檢查）"
elif [[ "$base" != "root:root" ]]; then fail user "$D 的擁有者／群組被改成 $base，應維持 root:root"
elif [[ "$basic" != "user::rwx group::r-x other::--- " ]]; then fail user "$D 的基本權限被改了（$basic），應維持 750"
elif ! grep -qE '^mask::rwx$' <<<"$A"; then fail user "已有 user:$U:rwx，但遮罩（mask）不是 rwx，實際權限被削減了"
else pass user "$U 對 $D 有 rwx，擁有者與基本權限未變"; fi

if has "$A" "group:$G:r-x"; then pass group "$G 群組對 $D 有 r-x"
else fail group "$D 的 ACL 沒有 group:$G:r-x"; fi

if has "$A" "default:user:$U:rwx"; then pass default "$D 已設預設 ACL，新檔案會自動給 $U rwx"
else fail default "$D 沒有預設 ACL default:user:$U:rwx（getfacl 應看到 default: 開頭的行）"; fi

if [[ ! -f "$F" ]]; then fail mask "找不到 $F（練習環境異常，請重建）"
else
  B=$(acl "$F")
  if ! has "$B" "user:$U:rw-"; then fail mask "$F 的 ACL 沒有 user:$U:rw-"
  elif ! has "$B" "mask::r--"; then fail mask "$F 有 user:$U:rw-，但遮罩是「$(grep '^mask::' <<<"$B" | cut -d: -f3)」，應為 r--"
  else pass mask "$F：$U 的項目是 rw-，遮罩 r-- 讓實際權限只剩讀取"; fi
fi
