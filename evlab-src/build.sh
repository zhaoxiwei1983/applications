#!/bin/sh
set -eu
mkdir -p dist
cp server.mjs run.sh package.json dist/
cp -R public dist/public
chmod 755 dist/run.sh
test -f dist/server.mjs
test -x dist/run.sh
test -f dist/public/index.html
