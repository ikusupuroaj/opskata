#!/usr/bin/env bash
# 產生單一檔案的安裝程式：dist/opskata（installer/opskata.sh＋程式本體 tar.gz 的 base64）
# 用法：scripts/build-installer.sh      （在 macOS 或 Linux 都可以執行）
#   預設不含角色與道場素材（public/assets/game/：Gemini 產的、授權未確認），產出的檔案可以公開發布。
#   WITH_GAME_ART=1 scripts/build-installer.sh  含素材，產生 dist/opskata-with-art：只給自己的主機用，不能放上 GitHub。
# 程式本體只放執行需要的檔案；開發用的 test/、state/、ctl.sh、本專案教訓檔不放。
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR"
VERSION="$(tr -d '[:space:]' < VERSION)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "VERSION 格式不對：$VERSION"; exit 1; }
# 打包前要用 Node.js 檢查題目格式；沒裝時直接說清楚，不要印成「題目格式檢查沒過」（2026-12-08 全新機器實測）
command -v node >/dev/null || {
  echo "找不到 Node.js：打包前要用它檢查題目格式（需要 22 版以上）。"
  echo "Ubuntu 可以用：sudo snap install node --classic --channel=24/stable"
  exit 1
}
node scripts/check-labs.js >/dev/null || { echo "題目格式檢查沒過，先執行 node scripts/check-labs.js"; exit 1; }
FILES=(server public labs package.json VERSION LICENSE README.md CHANGELOG.md INSTALL.md OPERATIONS.md
       scripts/vm-guard.sh scripts/vm-guard.nft scripts/vm-guard-check.sh scripts/mp-guard.sh scripts/log-rotate.sh scripts/check-labs.js scripts/selftest-lab.js)
for f in "${FILES[@]}"; do [[ -e "$f" ]] || { echo "缺少 $f"; exit 1; }; done
mkdir -p dist
name=opskata; ART_OPTS=(--exclude public/assets/game)
if [[ "${WITH_GAME_ART:-}" == 1 ]]; then name=opskata-with-art; ART_OPTS=(--exclude .DS_Store); fi
out="dist/$name"
tmp="$(mktemp)"
# COPYFILE_DISABLE：macOS 的 tar 不要夾帶 ._ 開頭的屬性檔
# 檔案擁有者一律寫成 root（0）：不把打包者電腦的帳號名稱留在公開的安裝檔裡
if tar --version 2>/dev/null | grep -q bsdtar; then OWNER_OPTS=(--uid 0 --gid 0 --uname root --gname root)
else OWNER_OPTS=(--owner=0 --group=0 --numeric-owner); fi
COPYFILE_DISABLE=1 tar czf "$tmp" "${OWNER_OPTS[@]}" --exclude '.DS_Store' --exclude '._*' "${ART_OPTS[@]}" "${FILES[@]}"
# 最後一道檢查：公開的安裝檔裡不能有素材
if [[ "$name" == opskata ]] && tar tzf "$tmp" | grep "assets/game/"; then
  rm -f "$tmp"; echo "上面這些素材不能公開，已取消打包。"; exit 1
fi
sed "s/__OPSKATA_VERSION__/$VERSION/" installer/opskata.sh > "$out"
grep -q '^__OPSKATA_PAYLOAD_BELOW__$' "$out" && { echo "installer/opskata.sh 裡不該有本體標記行"; exit 1; }
printf '%s\n' "__OPSKATA_PAYLOAD_BELOW__" >> "$out"
base64 < "$tmp" | fold -w 76 >> "$out"
rm -f "$tmp"
chmod 0755 "$out"
( cd dist && { command -v sha256sum >/dev/null && sha256sum "$name" || shasum -a 256 "$name"; } > "$name.sha256" )
echo "已產生 $out（版本 $VERSION，$(du -h "$out" | cut -f1)）；檢查碼 $out.sha256"
