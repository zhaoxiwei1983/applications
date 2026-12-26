#!/bin/sh
set -e
rm -rf dist
mkdir -p dist
cp server.mjs package.json run.sh dist/
cp -r public dist/public
chmod +x dist/run.sh
