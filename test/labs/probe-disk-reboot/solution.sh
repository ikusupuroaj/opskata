#!/bin/bash
set -eu
touch /run/lab-probe
ip link set ens4 up
ip link set ens5 up
pvcreate -q /dev/loop10 /dev/loop11
vgcreate -q vgprobe /dev/loop10 /dev/loop11
lvcreate -q -y -L 1.5G -n lvprobe vgprobe
mkfs.xfs -q /dev/vgprobe/lvprobe
mkdir -p /data
echo "/dev/vgprobe/lvprobe /data xfs defaults 0 0" >> /etc/fstab
systemctl daemon-reload
mount /data
