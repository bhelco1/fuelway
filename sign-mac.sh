#!/bin/bash
# Re-sign Fuelway.app with Apple's codesign (ad-hoc). Run on the Mac after each rebuild.
set -e
APP="$(cd "$(dirname "$0")" && pwd)/dist/Fuelway.app"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP" && echo "Fuelway.app signature OK"
