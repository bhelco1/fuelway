#!/bin/bash
# Builds Fuelway (if needed) and installs it on an Android phone connected by USB.
set -e
cd "$(dirname "$0")"
APK="../dist/Fuelway.apk"
ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
[ -x "$ADB" ] || { echo "adb not found at $ADB"; exit 1; }

if [ "$1" = "--rebuild" ] || [ ! -f "$APK" ]; then ./build-android.sh; fi

"$ADB" start-server >/dev/null 2>&1
STATE=$("$ADB" devices | sed 1d | awk 'NF{print $2}' | head -1)
case "$STATE" in
  device) ;;
  unauthorized) echo "Phone found, but not authorized yet: unlock it and tap 'Allow' on the USB debugging prompt, then run this again."; exit 1;;
  "") echo "No phone found. Plug it in by USB with USB debugging turned on, then run this again."; exit 1;;
  *) echo "Phone state: $STATE. Unplug/replug it and run this again."; exit 1;;
esac
echo "Installing on: $("$ADB" shell getprop ro.product.model | tr -d '\r')"
"$ADB" install -r "$APK"
"$ADB" shell monkey -p com.bobby.fuelway -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 && echo "Fuelway is installed and opening on your phone."
