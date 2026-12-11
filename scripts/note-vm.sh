#!/usr/bin/env bash
# 學習筆記實機檢查：在練習主機上開一台全新的 Ubuntu 24.04 測試機，依序執行筆記裡所有 <pre data-run> 指令，印出結果。
# 用法（在 lab-portal 資料夾、從開發機執行）：
#   scripts/note-vm.sh <ssh 目標，例如 帳號@主機> <筆記.html> [--disks 1G,1G] [--prelude scripts/note-preludes/xxx.sh] [--size 1,1G,8G] [--keep] [--image 24.04]
#   --disks：練習磁碟大小（逗號分隔），接成 /dev/loop10、loop11…；用和 opskata 練習機同一段程式（server/labenv.js 的
#            diskSetupScript），開機會自動接回，所以 fstab、swap 的重開機檢查做得到。大小照對應題目 lab.json 的 vms[].disks
#   --prelude：其他準備指令（例如 note-preludes/dummy-ens4.sh 假網卡），不寫在筆記裡
#   --after-reboot '指令'：筆記指令全部成功後重開測試機，等它開好再以 root 執行這些檢查指令（任何一行失敗就算失敗），
#            例如 'findmnt /srv/web && swapon --show | grep -q dm-'。筆記有「重開機後還要在」的設定就一定要加
#   --size 2,2G,10G：測試機的 CPU 數、記憶體、磁碟（預設 1,1G,8G），照對應題目 lab.json 的 vms[] 規格（例如 O6 libvirt 要 2,2G,10G）
#   --keep：跑完不刪測試機（要進去看時用），名稱會印出來，用完請 multipass delete --purge
# 主機連線資訊不寫進任何檔案，每次由使用者提供。測試機名稱以 lptest- 開頭：opskata 後端不會把它當孤兒刪掉。
# 結束碼：筆記指令全部成功為 0，否則非 0。
set -euo pipefail
cd "$(dirname "$0")/.."

[[ $# -ge 2 ]] || { sed -n '2,10p' "$0"; exit 2; }
HOST="$1"; NOTE="$2"; shift 2
PRELUDE=(); DISKS=""; AFTER=""; KEEP=0; IMAGE=24.04; SIZE=1,1G,8G
while [[ $# -gt 0 ]]; do
  case "$1" in
    --prelude) PRELUDE+=("$2"); shift 2 ;;
    --disks) DISKS="$2"; shift 2 ;;
    --after-reboot) AFTER="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --image) IMAGE="$2"; shift 2 ;;
    --size) SIZE="$2"; shift 2 ;;
    *) echo "不認得的參數：$1"; exit 2 ;;
  esac
done
[[ "$SIZE" =~ ^[0-9]+,[0-9]+[MG],[0-9]+G$ ]] || { echo "--size 格式要像 2,2G,10G"; exit 2; }
IFS=, read -r CPUS MEM VDISK <<< "$SIZE"
[[ -f "$NOTE" ]] || { echo "找不到筆記：$NOTE"; exit 2; }

ID="$(basename "$NOTE" .html | tr 'A-Z' 'a-z')"
VM="lptest-note-$ID-$RANDOM"
TMP="$(mktemp)"; PRE="$(mktemp)"; trap 'rm -f "$TMP" "$PRE"' EXIT
# 準備指令：練習磁碟（和練習機同一段程式）＋各個 --prelude 檔，合成一個檔交給 run-note.js
if [[ -n "$DISKS" ]]; then
  node --input-type=module -e "import { diskSetupScript } from './server/labenv.js'; process.stdout.write(diskSetupScript(process.argv[1].split(',')))" "$DISKS" >> "$PRE"
  echo 'lsblk /dev/loop1[0-9] 2>/dev/null || true' >> "$PRE"
fi
for f in ${PRELUDE[@]+"${PRELUDE[@]}"}; do cat "$f" >> "$PRE"; echo >> "$PRE"; done   # macOS 的 bash 3.2：空陣列在 set -u 下要這樣寫
if [[ -s "$PRE" ]]; then node scripts/run-note.js "$NOTE" --prelude "$PRE" > "$TMP"; else node scripts/run-note.js "$NOTE" > "$TMP"; fi
REMOTE="note-$ID-$$.sh"   # 放在主機家目錄：Multipass（snap）讀不到主機的 /tmp
scp -q "$TMP" "$HOST:$REMOTE"

echo "== 建立測試機 $VM（Ubuntu $IMAGE）"
set +e
AFTER_B64="$(printf '%s' "$AFTER" | base64 | tr -d '\n')"   # 檢查指令用 base64 傳，避免引號在 ssh 之間被拆開
[[ -n "$AFTER_B64" ]] || AFTER_B64=-   # 空字串參數經過 ssh 會消失、後面的參數全部錯位，所以用 - 代表「沒有」
ssh -o BatchMode=yes "$HOST" bash -s -- "$VM" "$REMOTE" "$IMAGE" "$KEEP" "$AFTER_B64" "$CPUS" "$MEM" "$VDISK" <<'REMOTE_EOF'
VM="$1"; SCRIPT="$2"; IMAGE="$3"; KEEP="$4"; AFTER=""; [[ "$5" == - ]] || AFTER="$(printf '%s' "$5" | base64 -d)"; CPUS="$6"; MEM="$7"; VDISK="$8"
multipass launch "$IMAGE" --name "$VM" --cpus "$CPUS" --memory "$MEM" --disk "$VDISK" </dev/null >/dev/null 2>&1 || { echo "測試機建立失敗"; rm -f ~/"$SCRIPT"; exit 3; }
# 每個 multipass 指令都接 </dev/null：這段腳本是從標準輸入餵進來的，不擋的話 multipass 會把後面的行吃掉
multipass transfer ~/"$SCRIPT" "$VM":/tmp/note.sh </dev/null
multipass exec "$VM" -- sudo bash /tmp/note.sh </dev/null
rc=$?
rm -f ~/"$SCRIPT"
if [ "$rc" = 0 ] && [ -n "$AFTER" ]; then
  echo "== 重開測試機，檢查設定是否撐過重開機"
  multipass restart "$VM" </dev/null >/dev/null 2>&1
  ok=0; for _ in $(seq 1 36); do multipass exec "$VM" -- true </dev/null >/dev/null 2>&1 && { ok=1; break; }; sleep 5; done
  if [ "$ok" = 1 ]; then
    multipass exec "$VM" -- sudo bash -euo pipefail -c "$AFTER" </dev/null
    rc=$?
    [ "$rc" = 0 ] && echo "== 重開機後檢查：通過" || echo "== 重開機後檢查：失敗"
  else
    echo "== 重開機後 3 分鐘連不上測試機"; rc=4
  fi
fi
if [ "$KEEP" = 1 ]; then echo "== 保留測試機 $VM（用完請 multipass delete --purge $VM）"; else multipass delete --purge "$VM" </dev/null; echo "== 已刪除測試機"; fi
exit $rc
REMOTE_EOF
rc=$?
set -e
# 成功就寫實跑紀錄（docs/note-runs.json）；只記 public/learn 底下的正式筆記
if [[ $rc -eq 0 ]]; then
  REC=(--image "$IMAGE")
  [[ "$SIZE" != 1,1G,8G ]] && REC+=(--size "$SIZE")
  [[ -n "$DISKS" ]] && REC+=(--disks "$DISKS")
  for f in ${PRELUDE[@]+"${PRELUDE[@]}"}; do REC+=(--prelude "$f"); done
  [[ -n "$AFTER" ]] && REC+=(--after-reboot "$AFTER")
  node scripts/record-note-run.js "$NOTE" "${REC[@]}"
fi
echo "== 結束碼 $rc"
exit $rc
