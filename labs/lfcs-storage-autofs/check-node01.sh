#!/usr/bin/env bash
# 驗收腳本（在 node01 執行）：輸出格式：PASS|FAIL <步驟 id> <說明>
# 只讀取狀態；會「存取」autofs 目錄（ls），這會觸發自動掛載，屬於 autofs 的正常行為。
# 可變數字（後端會在最前面加上）：P_base P_a P_b P_t
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
B=$P_base; T=$P_t

# 題目指定目錄上的 autofs 掛載點（/proc/mounts 的選項含 timeout=）
amnt() { awk -v m="$B" '$3 == "autofs" && $2 == m { print $4; exit }' /proc/mounts; }
# 重開機後 autofs 可能晚幾秒才起來：最多等約 15 秒（網站批改的總上限是 60 秒，後面還要存取三個目錄）
while [[ -z "$(amnt)" ]] && (( SECONDS < 15 )); do sleep 2; done
o=$(amnt)
if ! systemctl is-enabled --quiet autofs 2>/dev/null; then fail map "autofs 沒有設成開機自動啟動（或沒有安裝）"
elif [[ -z "$o" ]]; then fail map "$B 沒有由 autofs 接管（看 /etc/auto.master 或 /etc/auto.master.d/）"
elif [[ ",$o," != *",timeout=$T,"* ]]; then fail map "$B 已由 autofs 接管，但閒置逾時不是 $T 秒（目前：$(tr ',' '\n' <<< "$o" | grep '^timeout=' || echo 未設定)）"
else pass map "重開機後 $B 由 autofs 接管，閒置 $T 秒卸載"; fi

# 存取 $B/$1，檢查是否自動掛上 node02:/srv/nfs/$1 並讀得到它的 README
# 兩個名稱（或位址）是不是同一台：模擬考試會把主機改名（例如 q05-node02），學員寫新名稱、原名或位址都算對
ip4() { getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1 {print $1}'; }
same_host() { [[ "$1" == "$2" ]] || { local a b; a=$(ip4 "$1"); b=$(ip4 "$2"); [[ -n "$a" && "$a" == "$b" ]]; }; }
auto_ok() {
  local d="$B/$1" s
  timeout 6 grep -qF "LAB-S6 project $1" "$d/README.txt" 2>/dev/null || { sleep 1; timeout 4 grep -qF "LAB-S6 project $1" "$d/README.txt" 2>/dev/null; } || return 1
  s=$(findmnt -n -t nfs,nfs4 -o SOURCE --mountpoint "$d" 2>/dev/null | head -1)
  [[ "${s#*:}" == "/srv/nfs/$1" ]] && same_host "${s%%:*}" node02
}
static() { awk -v d="$B/$1" '$1 !~ /^#/ && $2 == d' /etc/fstab | grep -q .; }

if [[ -z "$o" ]]; then fail one "$B 沒有由 autofs 接管"
elif static "$P_a"; then fail one "$B/$P_a 寫在 /etc/fstab 裡（題目要用 autofs，不要固定掛載）"
elif auto_ok "$P_a"; then pass one "存取 $B/$P_a 時自動掛上 node02:/srv/nfs/$P_a"
else fail one "存取 $B/$P_a 沒有掛上 node02:/srv/nfs/$P_a（檢查對應檔與 nfs-common 套件）"; fi

if [[ -z "$o" ]]; then fail wild "$B 沒有由 autofs 接管"
elif auto_ok "$P_b" && auto_ok archive; then pass wild "存取 $B/$P_b、$B/archive 也會自動掛上（萬用設定）"
else fail wild "存取 $B/$P_b 或 $B/archive 沒有自動掛上（對應檔要用 * 與 & 的萬用寫法）"; fi
