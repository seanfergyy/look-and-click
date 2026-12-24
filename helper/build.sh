#!/bin/bash
# Builds "Gaze Mouse.app" next to this folder.
set -e
cd "$(dirname "$0")"
APP="../Gaze Mouse.app"
mkdir -p "$APP/Contents/MacOS"
swiftc -O -swift-version 5 Core.swift main.swift -o "$APP/Contents/MacOS/GazeMouse"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.gaze-mouse</string>
<key>CFBundleName</key><string>Gaze Mouse</string>
<key>CFBundleExecutable</key><string>GazeMouse</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
