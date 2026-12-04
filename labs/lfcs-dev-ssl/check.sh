#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_site P_days P_org P_legacy
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
CN="$P_site.example.com"
KEY="/etc/ssl/private/$P_site.key"; CRT="/etc/ssl/certs/$P_site.crt"; CSR="/etc/ssl/$P_site.csr"
subj() { openssl "$1" -in "$2" -noout -subject -nameopt RFC2253 2>/dev/null | sed 's/^subject=//'; }
has_rdn() { tr ',' '\n' <<<"$1" | grep -qx "$2"; }   # 主體裡有沒有完整的一項（例如 CN=shop.example.com）
keypub=$(openssl pkey -in "$KEY" -pubout 2>/dev/null)
bits=$(openssl pkey -in "$KEY" -noout -text 2>/dev/null | sed -n 's/.*Private-Key: (\([0-9]*\) bit.*/\1/p')

# 1. 金鑰與自簽憑證
if [[ -z "$keypub" ]]; then fail cert "找不到或讀不了私鑰 $KEY（要是沒有密碼的金鑰）"
elif ! openssl pkey -in "$KEY" -noout -text 2>/dev/null | grep -qi 'modulus'; then fail cert "$KEY 不是 RSA 金鑰"
elif (( ${bits:-0} < 2048 )); then fail cert "$KEY 只有 ${bits:-?} 位元，要 2048 以上"
elif ! openssl x509 -in "$CRT" -noout 2>/dev/null; then fail cert "找不到或讀不了憑證 $CRT"
elif [[ "$(openssl x509 -in "$CRT" -noout -pubkey 2>/dev/null)" != "$keypub" ]]; then fail cert "$CRT 不是用 $KEY 這把金鑰產生的"
elif ! has_rdn "$(subj x509 "$CRT")" "CN=$CN"; then fail cert "$CRT 的主體是「$(subj x509 "$CRT")」，CN 應為 $CN"
elif [[ "$(subj x509 "$CRT")" != "$(openssl x509 -in "$CRT" -noout -issuer -nameopt RFC2253 | sed 's/^issuer=//')" ]]; then fail cert "$CRT 不是自簽憑證（簽發者和主體不同）"
else
  nb=$(date -u -d "$(openssl x509 -in "$CRT" -noout -startdate | cut -d= -f2)" +%s)
  na=$(date -u -d "$(openssl x509 -in "$CRT" -noout -enddate | cut -d= -f2)" +%s)
  d=$(( (na - nb) / 86400 ))
  if (( d < P_days - 1 || d > P_days + 1 )); then fail cert "$CRT 效期是 $d 天，應為 $P_days 天"
  else pass cert "金鑰與 $P_days 天自簽憑證（CN=$CN）正確"; fi
fi

# 2. CSR：同一把金鑰、簽章有效、主體有 O 與 CN
if ! openssl req -in "$CSR" -noout 2>/dev/null; then fail csr "找不到或讀不了 CSR $CSR"
elif ! openssl req -in "$CSR" -noout -verify >/dev/null 2>&1; then fail csr "$CSR 簽章驗證失敗"
elif [[ -z "$keypub" || "$(openssl req -in "$CSR" -noout -pubkey 2>/dev/null)" != "$keypub" ]]; then fail csr "$CSR 不是用 $KEY 產生的（要用同一把金鑰）"
elif ! has_rdn "$(subj req "$CSR")" "CN=$CN" || ! has_rdn "$(subj req "$CSR")" "O=$P_org"; then fail csr "$CSR 的主體是「$(subj req "$CSR")」，要有 O=$P_org 與 CN=$CN"
else pass csr "CSR 正確（O=$P_org、CN=$CN）"; fi

# 3. nginx 443 送出的就是這張憑證（重開機後可能還在啟動，最多等 15 秒）
fp_file=$(openssl x509 -in "$CRT" -noout -fingerprint -sha256 2>/dev/null)
fp_live=""
for _ in $(seq 15); do
  fp_live=$(openssl s_client -connect 127.0.0.1:443 -servername "$CN" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256 2>/dev/null)
  [[ -n "$fp_live" ]] && break; sleep 1
done
if [[ "$(systemctl is-enabled nginx 2>/dev/null)" != "enabled" ]]; then fail https "nginx 沒有設成開機自動啟動"
elif [[ -z "$fp_live" ]]; then fail https "443 埠沒有提供 HTTPS（重開機後；sudo nginx -t 看設定）"
elif [[ -z "$fp_file" || "$fp_live" != "$fp_file" ]]; then fail https "443 送出的不是 $CRT 這張憑證"
elif [[ "$(curl -k -s -m 5 -o /dev/null -w '%{http_code}' https://127.0.0.1/)" != 2* ]]; then fail https "443 有憑證但網頁沒有正常回應（curl -k https://127.0.0.1/）"
else pass https "nginx 用 $CRT 提供 HTTPS，重開機後正常"; fi

# 4. 舊憑證到期日
want=$(date -u -d "$(openssl x509 -in /etc/ssl/certs/legacy-api.crt -noout -enddate 2>/dev/null | cut -d= -f2)" +%F 2>/dev/null)
got=$(tr -d '[:space:]' < /opt/answers/legacy-expiry.txt 2>/dev/null)
if [[ -z "$got" ]]; then fail expiry "/opt/answers/legacy-expiry.txt 沒有內容"
elif [[ ! "$got" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then fail expiry "答案「$got」不是 YYYY-MM-DD 格式"
elif [[ "$got" != "$want" ]]; then fail expiry "答案是 $got，不是 legacy-api.crt 的到期日"
else pass expiry "legacy-api.crt 到期日 $got 正確"; fi
