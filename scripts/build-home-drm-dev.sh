#!/usr/bin/env bash
# Package an isolated Glasshouse Home shell for the loopback emulator.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$DIST"
APP="$ROOT/server/assets/home-app"
cp -R "$APP/assets" "$APP/appinfo.json" "$APP/index.html" "$STAGE/"
node - "$STAGE" <<'JS'
const fs = require('fs');
const dir = process.argv[2];
const infoPath = dir + '/appinfo.json';
const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
info.id = 'com.glasshouse.home.drm.dev';
info.title = 'Glasshouse Home DRM Dev';
delete info.appCategory;
delete info.splashBackground;
info.requiredACG = [];
fs.writeFileSync(infoPath, JSON.stringify(info, null, 2));
const index = dir + '/index.html';
fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('var PORT = 8080;', 'var PORT = 18088;'));
JS
ares-package --outdir "$DIST" "$STAGE"
