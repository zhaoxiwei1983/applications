#!/bin/sh
if [ -f dist/server.mjs ]; then cd dist; fi
exec node server.mjs
