#!/bin/bash
# Packages Fuelway.app for sending to another Mac -> dist/Fuelway-mac.zip
# Uses Apple's ditto, which keeps the app's internal links, permissions and signature intact.
# (Zipping or uploading the .app folder any other way can break it.)
set -e
cd "$(dirname "$0")"
"./sign-mac.sh"
rm -f dist/Fuelway-mac.zip
ditto -c -k --sequesterRsrc --keepParent dist/Fuelway.app dist/Fuelway-mac.zip
echo "Send this file: $(pwd)/dist/Fuelway-mac.zip  ($(du -h dist/Fuelway-mac.zip | cut -f1))"
echo "Built for Apple-chip Macs (M1/M2/M3/M4...). It will not run on Intel Macs."
