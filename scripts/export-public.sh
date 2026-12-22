#!/usr/bin/env bash
# 產生要公開到 GitHub 的乾淨版本：取目前已提交的內容（不含未提交的修改），
# 排除內部檔案，建立一個「只有一個提交、沒有過去歷史」的新 git 資料夾。不會上傳任何東西。
# 用法：[EXPORT_DENY=字,字] scripts/export-public.sh <輸出資料夾>（資料夾不能已經存在）
# 上傳由人決定：cd <輸出資料夾> && git remote add origin … && git push -u origin main
set -euo pipefail

EXCLUDE=(lessons.md DESIGN.md public/assets/game)   # 內部教訓、參考別家網站的設計分析：不公開；
                                                   # 角色與道場素材是 Gemini 產的、授權未確認（2026-12-12 使用者選「先不公開」），沒有它網站照常運作、角色不出現（道場頁只剩每日任務、週連續、備份進度）
NAME=ikusupuroaj
EMAIL=359494742+ikusupuroaj@users.noreply.github.com

die() { printf '[失敗] %s\n' "$1" >&2; exit 1; }
OUT="${1:-}"
[[ -n "$OUT" ]] || die "用法：scripts/export-public.sh <輸出資料夾>"
[[ ! -e "$OUT" ]] || die "$OUT 已經存在，請換一個資料夾或先自行移走"
case "$OUT" in /*) ;; *) OUT="$PWD/$OUT" ;; esac   # 先轉成絕對路徑，下面 cd 之後才不會指到別處
cd "$(dirname "$0")/.."
git cat-file -e HEAD:VERSION 2>/dev/null || die "最新的提交裡沒有 VERSION 檔：請先提交目前的修改再匯出。"
[[ -z "$(git status --porcelain)" ]] || echo "注意：有未提交的修改，這些不會被匯出（只匯出已提交的內容）。"

VERSION="$(git show HEAD:VERSION | tr -d '[:space:]')"
mkdir -p "$OUT"
git archive HEAD | tar -x -C "$OUT"
for f in "${EXCLUDE[@]}"; do rm -rf "${OUT:?}/$f"; done

# 最後一道檢查：不能有私人網段（Tailscale 100.64–127.x）IP、本機帳號名稱，以及執行時用環境變數 EXPORT_DENY
# 給的字（逗號分隔，例如主機帳號；不寫進任何檔案）。文件裡合法的 Tailscale 網段寫法 100.64.0.0/10 先拿掉再比對。
DENY="$(id -un)"
[[ -n "${EXPORT_DENY:-}" ]] && DENY+="|${EXPORT_DENY//,/|}"
# 在輸出資料夾裡用相對路徑搜尋：印出的檔名才不會帶到本機路徑（路徑裡有本機帳號，會誤判）
if (cd "$OUT" && grep -rnIE "100\.|$DENY" .) | sed 's#100\.64\.0\.0/10##g' | grep -E "100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+|$DENY"; then
  rm -rf "${OUT:?}"; die "上面這些內容不能公開，已取消匯出。"
fi

git -C "$OUT" init -q -b main
git -C "$OUT" add -A
git -C "$OUT" -c user.name="$NAME" -c user.email="$EMAIL" commit -q -m "opskata $VERSION"
echo "已匯出到 $OUT（版本 $VERSION，$(git -C "$OUT" ls-files | wc -l | tr -d ' ') 個檔案，1 個提交）。"
