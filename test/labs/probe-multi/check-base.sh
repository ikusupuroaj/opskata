#!/bin/bash
# 在 base 檢查：作答留下的標記，以及用名稱 ssh 到 node01、對方主機名稱正確（不加任何選項，和學員一樣）
h=$(sudo -u ubuntu ssh -o BatchMode=yes node01 hostname 2>/dev/null)
[ -e /home/ubuntu/persist-mark ] && [ "$h" = node01 ] && echo "PASS persist base 可以 ssh node01（主機名稱 $h）" || echo "FAIL persist 沒有標記或 ssh node01 失敗（回傳「$h」）"
