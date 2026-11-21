#!/bin/bash
# 卸载本项目的两个 launchd 启动项。
set -uo pipefail
for label in com.obcc.dsh-phone-tunnel com.obcc.dsh-desktop-forward; do
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null && echo "已停止 $label"
  rm -f "$HOME/Library/LaunchAgents/$label.plist"
done
echo "已移除启动项（日志保留在 /tmp/dsh-webview-*.log）"
