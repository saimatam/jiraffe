#!/bin/bash
# Builds Jiraffe.app and Jiraffe.dmg in tray/dist.
# For distribution:
#   SIGN_ID="Developer ID Application: Enablor Inc (RWU5U3CGSM)" NOTARY_PROFILE=Jiraffe ./package.sh
# signs, notarizes and staples. Without SIGN_ID the app is signed ad hoc (fine on this Mac only).
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(grep -m1 '^version' Cargo.toml | cut -d'"' -f2)
APP=dist/Jiraffe.app
cargo build --release
rm -rf dist && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp target/release/jiraffe "$APP/Contents/MacOS/jiraffe"
cp assets/giraffe-1024.png "$APP/Contents/Resources/"

# App icon from the 1024px giraffe.
SET=dist/AppIcon.iconset; mkdir -p "$SET"
for s in 16 32 128 256 512; do
  sips -z $s $s assets/giraffe-1024.png --out "$SET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) assets/giraffe-1024.png --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$SET" -o "$APP/Contents/Resources/AppIcon.icns" && rm -rf "$SET"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Jiraffe</string>
  <key>CFBundleDisplayName</key><string>Jiraffe</string>
  <key>CFBundleIdentifier</key><string>com.jiraffe.tray</string>
  <key>CFBundleExecutable</key><string>jiraffe</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppleEventsUsageDescription</key><string>Jiraffe shows notifications and its dialogs through macOS scripting.</string>
</dict></plist>
PLIST

if [ -n "${SIGN_ID:-}" ]; then
  codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$APP"
else
  codesign --force --sign - "$APP"
fi

# Disk image with a shortcut to Applications for drag-to-install.
STAGE=dist/dmg; mkdir -p "$STAGE"; cp -R "$APP" "$STAGE/"; ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname "Jiraffe" -srcfolder "$STAGE" -ov -format UDZO "dist/Jiraffe-$VERSION.dmg"
rm -rf "$STAGE"
if [ -n "${SIGN_ID:-}" ]; then codesign --sign "$SIGN_ID" "dist/Jiraffe-$VERSION.dmg"; fi
# Notarize when a notarytool keychain profile is given (NOTARY_PROFILE=Jiraffe), then staple
# Apple's ticket to the disk image and the app so they open without warnings, even offline.
if [ -n "${SIGN_ID:-}" ] && [ -n "${NOTARY_PROFILE:-}" ]; then
  xcrun notarytool submit "dist/Jiraffe-$VERSION.dmg" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "dist/Jiraffe-$VERSION.dmg"
  xcrun stapler staple "$APP"
  spctl -a -vv "$APP"
fi
echo "Built $APP and dist/Jiraffe-$VERSION.dmg"
