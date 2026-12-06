#!/bin/bash
# Tests the key in fuelway-key.txt against the four Google APIs Fuelway uses. Never prints the key.
K=$(tr -d '[:space:]' < "$(dirname "$0")/fuelway-key.txt")
show() { python3 -c 'import json,sys
try:
  d=json.load(sys.stdin); e=d.get("error")
  print("  OK" if not e else "  FAIL: "+e.get("status","")+" - "+e.get("message","")[:220])
except Exception as x: print("  (unreadable reply)")'; }
echo "Places API (New):"
curl -s -X POST https://places.googleapis.com/v1/places:searchText -H "Content-Type: application/json" -H "X-Goog-Api-Key: $K" -H "X-Goog-FieldMask: places.displayName" -d '{"textQuery":"Provo, UT","pageSize":1}' | show
echo "Routes API:"
curl -s -X POST https://routes.googleapis.com/directions/v2:computeRoutes -H "Content-Type: application/json" -H "X-Goog-Api-Key: $K" -H "X-Goog-FieldMask: routes.distanceMeters" -d '{"origin":{"address":"Provo, UT"},"destination":{"address":"Orem, UT"},"travelMode":"DRIVE"}' | show
echo "Map Tiles API:"
curl -s -X POST "https://tile.googleapis.com/v1/createSession?key=$K" -H "Content-Type: application/json" -d '{"mapType":"roadmap","language":"en-US","region":"US"}' | show
echo "Weather API:"
curl -s "https://weather.googleapis.com/v1/forecast/hours:lookup?key=$K&location.latitude=40.2338&location.longitude=-111.6585&hours=1&pageSize=1&unitsSystem=IMPERIAL" | show
