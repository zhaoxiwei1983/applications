#!/bin/sh
set -eu

# EVLAB 单文件应用 + 无依赖 Node 服务端：
# 构建产物目录 dist/，运行时入口 dist/run.sh（工作目录为 dist）。
mkdir -p dist
cp server.mjs package.json run.sh dist/
cp -R public dist/public
chmod 755 dist/run.sh
