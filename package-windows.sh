#!/usr/bin/env bash
# Run from the repository root with Zig 0.13, NSIS 3, Node 22+, unzip and a Windows Electron zip.
set -euo pipefail
archive=${1:?Supply the Windows x64 Electron zip matching package-lock.json}
version=$(node -p "require('electron/package.json').version")
key="electron-v$version-win32-x64.zip"
hash=$(node -p "require('electron/checksums.json')['$key']")
echo "$hash  $archive" | sha256sum -c -
mkdir -p dist
stage=$(mktemp -d "$PWD/dist/stage.XXXXXX")
unzip -q "$archive" -d "$stage"
mv "$stage/electron.exe" "$stage/OmegaRIP.exe"
dest="$stage/resources/app"
mkdir -p "$dest"
cp package*.json "$dest/"
(cd "$dest" && npm ci --omit=dev --os=win32 --cpu=x64 --no-audit)
zig cc -target x86_64-windows-gnu -O2 -fno-exceptions -fno-rtti driver.cpp -lgdi32 -lcomdlg32 -luser32 -o "$dest/omega-driver.exe"
zig cc -target x86_64-windows-gnu -O2 -fno-exceptions -fno-rtti raw.cpp -municode -lwinspool -luser32 -o "$dest/omega-raw.exe"
cp raster.cjs output.cjs pdf-export.cjs routing.cjs profiles.json machines.json machines.cjs discover.cjs ipp.cjs telemetry.cjs engine.cjs controller.cjs main.cjs preload.cjs worker.cjs layout.js ui.js index.html style.css README.md DRIVER-COMPATIBILITY.md "$dest/"
cp -r adapters-examples "$dest/"
makensis "-DSTAGE=$stage" installer.nsi
