#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_vm P_mem P_cpus P_size P_old
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
I=/var/lib/libvirt/images; VM=$P_vm; OLD=$P_old
BASE=$I/ubuntu-24.04-minimal.img; DISK=$I/$VM.qcow2

# disk：qcow2、底層是雲端映像、虛擬大小正確（-U：虛擬機開著也能讀）
if [[ ! -f "$DISK" ]]; then fail disk "找不到 $DISK"
else
  read -r fmt vsize back < <(qemu-img info -U --output=json "$DISK" 2>/dev/null | python3 -c '
import json, sys
try: d = json.load(sys.stdin)
except Exception: d = {}
print(d.get("format", "?"), d.get("virtual-size", 0), d.get("full-backing-filename") or d.get("backing-filename") or "-")')
  want=$(( P_size * 1024 * 1024 * 1024 ))
  if [[ "$fmt" != qcow2 ]]; then fail disk "$DISK 的格式是 ${fmt:-未知}，不是 qcow2"
  elif [[ "$back" == - || "$(readlink -f "$back" 2>/dev/null)" != "$(readlink -f "$BASE")" ]]; then fail disk "$DISK 沒有以 $BASE 為底（backing file：$back）"
  elif [[ "$vsize" != "$want" ]]; then fail disk "$DISK 的虛擬大小是 $(( vsize / 1024 / 1024 / 1024 ))G，要 ${P_size}G"
  else pass disk "$DISK 以雲端映像為底，大小 ${P_size}G"; fi
fi

# create：虛擬機存在、規格正確、用的是那顆磁碟、正在跑
info=$(virsh dominfo "$VM" 2>/dev/null)
field() { printf '%s\n' "$info" | sed -n "s/^$1:[[:space:]]*//p" | head -1; }
if [[ -z "$info" ]]; then fail create "找不到虛擬機 $VM"
else
  mem=$(field 'Max memory' | awk '{print $1}'); cpu=$(field 'CPU(s)'); st=$(field State)
  disks=$(virsh domblklist "$VM" --details 2>/dev/null | awk '$2 == "disk" {print $4}' | xargs -r -n1 readlink -f)
  if [[ "$mem" != "$(( P_mem * 1024 ))" ]]; then fail create "$VM 的記憶體是 $(( ${mem:-0} / 1024 )) MiB，要 $P_mem MiB"
  elif [[ "$cpu" != "$P_cpus" ]]; then fail create "$VM 有 ${cpu:-?} 顆 vCPU，要 $P_cpus 顆"
  elif ! grep -qxF "$(readlink -f "$DISK")" <<<"$disks"; then fail create "$VM 沒有使用 $DISK 當磁碟"
  elif [[ "$st" != running ]]; then fail create "$VM 目前是「${st:-未知}」，沒有在跑"
  else pass create "$VM 正在跑（$P_mem MiB、$P_cpus vCPU）"; fi
fi

# autostart：有設定自動啟動，而且（重開機後）真的在跑
if [[ -z "$info" ]]; then fail autostart "找不到虛擬機 $VM"
elif [[ "$(field Autostart)" != enable ]]; then fail autostart "$VM 沒有設定自動啟動"
elif [[ "$(field State)" != running ]]; then fail autostart "$VM 設了自動啟動，但目前沒有在跑"
else pass autostart "$VM 會隨主機自動啟動"; fi

# remove：定義和磁碟都不在了
if virsh dominfo "$OLD" >/dev/null 2>&1; then fail remove "虛擬機 $OLD 還在（virsh list --all 看得到）"
elif [[ -e "$I/$OLD.qcow2" ]]; then fail remove "$OLD 的定義移除了，但磁碟 $I/$OLD.qcow2 還在"
else pass remove "$OLD 和它的磁碟都已移除"; fi
