#!/bin/sh
set -eu
mkdir -p dist
cp server.mjs package.json run.sh dist/
cp -R public dist/public
chmod 755 dist/run.sh
