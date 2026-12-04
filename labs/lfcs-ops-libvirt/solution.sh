#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_vm P_mem P_cpus P_size P_old
set -euo pipefail
I=/var/lib/libvirt/images
qemu-img create -q -f qcow2 -F qcow2 -b "$I/ubuntu-24.04-minimal.img" "$I/$P_vm.qcow2" "${P_size}G"
virt-install --name "$P_vm" --memory "$P_mem" --vcpus "$P_cpus" --disk "path=$I/$P_vm.qcow2,bus=virtio" --import \
  --osinfo detect=on,require=off --network network=default --graphics none --noautoconsole
virsh autostart "$P_vm"
virsh destroy "$P_old" >/dev/null 2>&1 || true
virsh undefine "$P_old" --remove-all-storage
