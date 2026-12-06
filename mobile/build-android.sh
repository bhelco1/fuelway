#!/bin/bash
# Builds Fuelway for Android on this Mac -> ~/Projects/Fuelway/dist/Fuelway.apk
# Needs: Node/npm, Android Studio (for its Java + the Android SDK).
set -e
cd "$(dirname "$0")"
MOBILE="$(pwd)"; DIST="$MOBILE/../dist"

if [ -z "$JAVA_HOME" ]; then
  for d in "/Applications/Android Studio.app/Contents/jbr/Contents/Home" "$HOME/Applications/Android Studio.app/Contents/jbr/Contents/Home"; do
    [ -x "$d/bin/java" ] && export JAVA_HOME="$d" && break
  done
fi
[ -n "$JAVA_HOME" ] || { echo "Java not found. Install Android Studio, or set JAVA_HOME."; exit 1; }
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
[ -d "$SDK/platforms" ] || { echo "Android SDK not found at $SDK. Open Android Studio once to install it."; exit 1; }
command -v npm >/dev/null || { echo "npm not found. Install Node.js."; exit 1; }
echo "Java: $JAVA_HOME"; echo "SDK:  $SDK"

npm install --no-audit --no-fund
node build-www.js
npx cap sync android
echo "sdk.dir=$SDK" > android/local.properties
cd android && ./gradlew assembleDebug
mkdir -p "$DIST" && cp app/build/outputs/apk/debug/app-debug.apk "$DIST/Fuelway.apk"
echo; echo "Built: $DIST/Fuelway.apk"
