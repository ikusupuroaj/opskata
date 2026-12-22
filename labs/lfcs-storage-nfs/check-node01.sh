#!/usr/bin/env bash
# 驗收腳本（在 node01 執行）：只讀取狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_share P_mnt P_exp P_nbdmnt
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
M=$P_mnt; NM=$P_nbdmnt; SRC="/srv/nfs/$P_share"
# 兩個名稱（或位址）是不是同一台：模擬考試會把主機改名（例如 q05-node02），學員寫新名稱、原名或位址都算對
ip4() { getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1 {print $1}'; }
same_host() { [[ "$1" == "$2" ]] || { local a b; a=$(ip4 "$1"); b=$(ip4 "$2"); [[ -n "$a" && "$a" == "$b" ]]; }; }

# 先碰一下掛載點：學員若用 x-systemd.automount，第一次存取才會真的掛上
timeout 8 ls "$M" >/dev/null 2>&1
nfs_ok() {
  local s; s=$(findmnt -n -t nfs,nfs4 -o SOURCE --mountpoint "$M" 2>/dev/null | head -1)
  [[ "${s#*:}" == "$SRC" || "${s#*:}" == "$SRC/" ]] && same_host "${s%%:*}" node02 &&
    timeout 5 grep -qF "LAB-S4 NFS share $P_share" "$M/README.txt" 2>/dev/null
}
in_fstab() { awk -v m="$M" '$1 !~ /^#/ { p = $2; sub(/\/+$/, "", p); if (p == m && $3 ~ /^nfs4?$/) f = 1 } END { exit !f }' /etc/fstab; }
# 重開機後 node02 可能晚一點才好：等待最多約 20 秒；結果存起來給兩個步驟共用（網站批改的總上限是 60 秒）
ok=0
while :; do nfs_ok && { ok=1; break; }; (( SECONDS < 20 )) || break; sleep 2; timeout 5 ls "$M" >/dev/null 2>&1; done

if (( ok )); then pass nfs "$M 掛著 node02:$SRC，讀得到 README.txt"
else fail nfs "$M 沒有掛著 node02:$SRC（或讀不到 README.txt）"; fi

if ! in_fstab; then fail nfsboot "/etc/fstab 沒有 $M 的 NFS 設定"
elif (( ok )); then pass nfsboot "重開機後 $M 自動掛上 node02:$SRC"
else fail nfsboot "/etc/fstab 有 $M，但重開機後沒有掛上 node02:$SRC"; fi

ns=$(findmnt -n -o SOURCE --mountpoint "$NM" 2>/dev/null | head -1)
if [[ "$ns" != /dev/nbd* ]]; then fail nbd "$NM 沒有掛著 NBD 裝置（目前：${ns:-沒有掛載}）"
elif ! timeout 5 grep -qF "LAB-S4 NBD export $P_exp" "$NM/README.txt" 2>/dev/null; then fail nbd "$NM 掛著 $ns，但不是 node02 的 $P_exp（讀不到它的 README.txt）"
elif [[ "$(findmnt -n -o OPTIONS --mountpoint "$NM" | head -1 | cut -d, -f1)" != "ro" ]]; then fail nbd "$NM 已掛上 $P_exp，但不是唯讀（要用 -o ro）"
else pass nbd "$NM 以唯讀掛著 node02 的 $P_exp（$ns）"; fi
