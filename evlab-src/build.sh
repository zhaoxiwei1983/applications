#!/bin/sh
set -eu
rm -rf dist
mkdir -p dist
cp server.mjs package.json run.sh dist/
cp -R public dist/public
chmod 755 dist/run.sh
