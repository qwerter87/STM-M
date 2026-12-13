#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$ROOT/tools/luatools-auth"
BUILD_DIR="$ROOT/build"
BINARY="$BUILD_DIR/stm-m-luatools-auth"
COMPRESSED="$BUILD_DIR/stm-m-luatools-auth.gz"
LUA_OUTPUT="$ROOT/backend/luatools_helper_data.lua"

mkdir -p "$BUILD_DIR"
cd "$SOURCE"

# Current release target: Linux x86_64. End users do not need Go installed.
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
  go build -trimpath -ldflags='-s -w' -o "$BINARY" .

gzip -9 -c "$BINARY" > "$COMPRESSED"
SIZE="$(wc -c < "$BINARY" | tr -d ' ')"
COMPRESSED_SIZE="$(wc -c < "$COMPRESSED" | tr -d ' ')"
base64 -w 0 "$COMPRESSED" > "$BUILD_DIR/stm-m-luatools-auth.b64"
{
  printf 'return { size = %s, compressed_size = %s, data = "' "$SIZE" "$COMPRESSED_SIZE"
  cat "$BUILD_DIR/stm-m-luatools-auth.b64"
  printf '" }\n'
} > "$LUA_OUTPUT"

chmod 600 "$LUA_OUTPUT"
printf '[STM-M] Embedded compressed Linux x86_64 helper (%s → %s bytes).\n' "$SIZE" "$COMPRESSED_SIZE"
