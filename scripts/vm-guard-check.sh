#!/usr/bin/env bash
# opskata 維運修煉場：驗證「練習機只能連外網」（在主機上用一般帳號執行，不需要 sudo）
# 做法：開一台測試機（lptest-guard，約 1 分鐘、512 MB），從裡面往主機、區域網路、Tailscale、外網連，
#       比對應有的結果；結束（含 Ctrl+C）一律刪掉測試機。
# 結束碼：0＝全部符合；1＝有不符合；2＝測不了（例如開不了測試機）。
set -uo pipefail

VM=lptest-guard
MP=multipass
command -v $MP >/dev/null 2>&1 || MP=/snap/bin/multipass

cleanup() { $MP delete --purge "$VM" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 2' INT TERM

if $MP info "$VM" >/dev/null 2>&1; then
  echo "上一次的測試機 $VM 還在，先刪掉。"; cleanup
fi

# 主機自己的 IPv4 位址（不含 127.x 與 Multipass 網橋；網橋另外以閘道位址測）
mapfile -t HOST_IPS < <(ip -4 -o addr show | awk '$2!="lo" && $2 !~ /^mpqemubr/ {split($4,a,"/"); print a[1]}')
ROUTER="$(ip -4 route show default | awk '{print $3; exit}')"
TS_PEER="$(tailscale status 2>/dev/null | awk 'NR>1 && $1 ~ /^100\./ && $0 !~ /offline/ {print $1; exit}' || true)"

echo "開測試機 $VM（約 1 分鐘）…"
if ! $MP launch 24.04 --name "$VM" --cpus 1 --memory 512M --disk 5G >/dev/null 2>&1; then
  echo "[測不了] 開不了測試機"; exit 2
fi

# 在測試機裡跑；把要測的位址當參數傳進去（腳本先存檔再執行，避免裡面的指令吃掉標準輸入）
OUT="$($MP exec "$VM" -- bash -c 'f=$(mktemp); cat > "$f"; bash "$f" "$@" < /dev/null' _ "$ROUTER" "${TS_PEER:-}" "${HOST_IPS[@]}" <<'EOF' 2>&1
router="$1"; ts="$2"; shift 2; hosts=("$@")
gw=$(ip -4 route | awk '/default/{print $3; exit}')
tcp() { timeout 3 bash -c "echo > /dev/tcp/$1/$2" 2>/dev/null && echo open || echo closed; }
line() { echo "$1|$2|$3"; }   # 名稱|應有|實際
for p in 22 80 443 8080 8443 8790; do line "主機（閘道 $gw）:$p" closed "$(tcp "$gw" "$p")"; done
for h in "${hosts[@]}"; do for p in 22 80 443; do line "主機（${h%.*}.x）:$p" closed "$(tcp "$h" "$p")"; done; done
if [ -n "$router" ]; then for p in 80 443; do line "區域網路路由器:$p" closed "$(tcp "$router" "$p")"; done; fi
if [ -n "$ts" ]; then line "Tailscale 內網裝置 ping" closed "$(timeout 3 ping -c1 "$ts" >/dev/null 2>&1 && echo open || echo closed)"; fi
line "DNS 查詢" open "$(getent hosts archive.ubuntu.com >/dev/null && echo open || echo closed)"
line "外網 HTTP" open "$(curl -s -m8 -o /dev/null http://archive.ubuntu.com/ && echo open || echo closed)"
line "外網 HTTPS" open "$(curl -s -m8 -o /dev/null https://api.snapcraft.io/ && echo open || echo closed)"
line "ping 閘道" open "$(timeout 3 ping -c1 "$gw" >/dev/null 2>&1 && echo open || echo closed)"
EOF
)"

fail=0; n=0
while IFS='|' read -r name want got; do
  [[ -z "$name" || -z "$want" ]] && continue
  n=$((n+1))
  if [[ "$want" == "$got" ]]; then mark="符合"; else mark="不符合"; fail=1; fi
  want_txt=$([[ $want == open ]] && echo 連得到 || echo 連不到)
  got_txt=$([[ $got == open ]] && echo 連得到 || echo 連不到)
  printf '  [%s] %s：應該%s，實際%s\n' "$mark" "$name" "$want_txt" "$got_txt"
done <<<"$OUT"

if [[ $n -lt 5 ]]; then echo "[測不了] 測試機裡的檢查沒有正常執行："; echo "$OUT" | tail -5; exit 2; fi
if [[ $fail -eq 0 ]]; then echo "結果：全部符合（$n 項）"; else echo "結果：有不符合的項目"; fi
exit $fail
