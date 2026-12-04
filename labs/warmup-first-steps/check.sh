#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
D=/srv/warmup; F=$D/hello.txt

if [[ -d $D ]]; then pass dir "目錄 $D 已建立"
elif [[ -e $D ]]; then fail dir "$D 存在，但不是目錄"
else fail dir "找不到目錄 $D"; fi

if [[ ! -f $F ]]; then fail file "找不到檔案 $F"
elif [[ "$(sed 's/[[:space:]]*$//' "$F")" == "Hello LFCS" ]]; then pass file "$F 內容正確"
else fail file "$F 的內容是「$(head -c 60 "$F" | sed 's/ /·/g' | awk 'BEGIN{ORS="⏎"}1')」（空白顯示成 ·、換行顯示成 ⏎），應該只有一行 Hello LFCS（大小寫要一樣）"; fi

if [[ ! -f $F ]]; then fail perm "還沒有 $F"
else
  read -r owner mode < <(stat -c '%U %a' "$F")
  if [[ $owner == ubuntu && $mode == 600 ]]; then pass perm "擁有者 ubuntu、權限 600"
  else fail perm "目前擁有者 $owner、權限 $mode；應為擁有者 ubuntu、權限 600"; fi
fi
