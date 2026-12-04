#!/bin/bash
set -eu
sudo -u ubuntu ssh -o BatchMode=yes node01 touch from-base
sudo -u ubuntu touch /home/ubuntu/persist-mark
