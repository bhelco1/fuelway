# Stops search: Places and Routes notes (row C2)

What `src/core/stops.js` sends to Google and why, from Google's own documentation, read on 2026-12-06. Every statement links to the page it came from. "Not stated in the docs" means the pages linked here do not say it.

## Summary

- One lookup is **one Places Text Search** (search along route) and **at most one Routes `computeRoutes`** call. Nothing is fetched when the driver isn't on the road at the asked time, when the query is empty, or with the `stops` switch off. When the search finds nothing usable, the route call is skipped.
- The search bills as **Text Search Enterprise + Atmosphere** because of `routingSummaries`; the route call bills as **Compute Routes Essentials**. (Billing sections below.)
- Added drive time is Google's: (origin→place + place→end) − (origin→end), all three from Google routing data, all three ending at the same point (the end of the searched stretch).

## 1. The search request

`POST https://places.googleapis.com/v1/places:searchText`, the call `searchStations` in `src/core/google.js` already makes, with:

| Field | Value | Source |
|---|---|---|
| `textQuery` | what the driver typed, trimmed, at most 100 characters | [searchText reference](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places/searchText) |
| `pageSize` | 20, the maximum ("values above 20 will be set to 20"); one page only, so one request per press | [searchText reference](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places/searchText) |
| `searchAlongRouteParameters.polyline.encodedPolyline` | the trip's route from the window's start (below) to 10 route miles (`WEIGHTS.endMarginMiles`) past where the driver is 30 minutes after the asked time (the stop, if stopped then), or to the route's end if the driver arrives sooner or that is nearer | [searchText reference](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places/searchText) |
| `routingParameters.origin` | the window's start. "An explicit routing origin that overrides the origin defined in the polyline." | [RoutingParameters](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/RoutingParameters) |
| `routingParameters.travelMode` | `DRIVE` | [RoutingParameters](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/RoutingParameters) |
| `routingParameters.routingPreference` | `TRAFFIC_UNAWARE`, which is also the default; set so the legs are computed like the route call, which uses `TRAFFIC_UNAWARE` too | [RoutingParameters](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/RoutingParameters) |

The search window (Bobby, 2026-12-07, plan 5.4, #44) is a window of time: only places the driver would reach from 30 minutes (`WEIGHTS.earlierMinutes`) before the asked time to 30 minutes (`WEIGHTS.laterMinutes`) after it, both ends included, are offered. The window's start is where the driver is 30 minutes before the asked time: the trip's start if that is at or before departure, or the stop itself if the driver is stopped at a fuel or extra stop then. A result's arrival is the time the driver sets off from the window's start (that moment; departure for the start; leaving the stop for a stop) plus its first leg, plus the time the trip spends at each stop on the way (#46): a fuel stop's minutes, an added stop's minutes and its detour. The first leg is driving only, so without them a place past a stop would show early. A stop is on the way when the place projects onto the route past it, the order the planner gives them. A place reached after the window's end is dropped; none can be reached before its start, since the drive sets off from there. The 10 extra miles cover stretches Google drives faster than the timeline's average for the leg; past them, a place is dropped by its arrival anyway. A place that projects onto the route behind the window's start is dropped. Both `none` and `ok` replies carry `window` (`from`, `to`: the hour, from departure if that is later), which the screen names ("between 12:00 and 1:00 pm"). The where-line (`position.near`) still describes where the driver is at the asked time; the reply's `windowStart` carries the start's own position, time (`at`) and label (`near`).

## 2. Field mask

`places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.currentOpeningHours,places.utcOffsetMinutes,places.businessStatus,routingSummaries`

| Field | Used for | Text Search SKU |
|---|---|---|
| `places.id` | the stop's id | Essentials IDs Only |
| `places.displayName`, `places.formattedAddress` | display | Pro |
| `places.location` | "behind the window's start" check, fuel-stop proximity, the planner's placement | Pro |
| `places.businessStatus` | drop anything not `OPERATIONAL` | Pro |
| `places.utcOffsetMinutes` | the place's local time at arrival | Pro |
| `places.rating`, `places.userRatingCount` | score and display | Enterprise |
| `places.currentOpeningHours` | open at arrival | Enterprise |
| `routingSummaries` | the two legs (added drive time, arrival time) | Enterprise + Atmosphere |

Tiers from the field mask section of [Text Search (New)](https://developers.google.com/maps/documentation/places/web-service/text-search). `routingSummaries` takes no `places.` prefix: it is a child of the response root. [Routing summary with search along route](https://developers.google.com/maps/documentation/places/web-service/routing-summary-sar)

`places.utcOffsetMinutes` is one field beyond the list in the C2 prompt: without it the hours (given in the place's local time) cannot be compared with the arrival instant. It is a Pro field, so it does not change the request's SKU.

## 3. Billing tier

- A request is "billed at the highest SKU applicable to your request". [Places usage and billing](https://developers.google.com/maps/documentation/places/web-service/usage-and-billing) With `routingSummaries` in the mask the search is **Text Search Enterprise + Atmosphere**. Rating, review count and hours alone would be Enterprise; `routingSummaries` is what raises it. [Text Search (New)](https://developers.google.com/maps/documentation/places/web-service/text-search)
- Free allowance and price per 1,000 for that SKU are in `docs/weather-api-notes.md` section 4 (1,000 a month free, shared with the fuel searches, then $40 per 1,000 at the time that was read).
- The route call: "Compute Routes Essentials" is billed for "Requests to Compute Routes that don't use Pro or Enterprise features"; Pro is triggered by 11 or more intermediate waypoints, waypoint optimisation, `TRAFFIC_AWARE` routing or location modifiers. [Routes SKU details](https://developers.google.com/maps/billing-and-pricing/sku-details/routes) This call has none of those (origin and destination only, `TRAFFIC_UNAWARE`), so it is **Compute Routes Essentials**.

## 4. Which leg is which, and where they end

- With a routing origin, "Text Search (New) returns a two-leg trip time": "The first leg contains the travel duration and distance from the origin to the place." "The second leg contains the travel duration and distance from the place to the route destination." [Routing summary with search along route](https://developers.google.com/maps/documentation/places/web-service/routing-summary-sar)
- The route destination is the polyline's end: the same page says "the polyline destination specifies the directions destination". [Routing summary with search along route](https://developers.google.com/maps/documentation/places/web-service/routing-summary-sar)
- `routingSummaries[i]` belongs to `places[i]`: "each entry associates to the corresponding place in the same index in the `places` field". "If the routing summary is not available for one of the places, it will contain an empty entry." [searchText reference](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places/searchText) A place with an empty entry is dropped: its added time can't be known.

So the second leg ends at the end of the searched stretch, not at the trip's destination. `stops.js` therefore asks `computeRoute` for origin → the polyline's last point (the point as Google decodes it, rounded to 5 decimals), so all three legs share their ends. The added drive is then the cost of leaving the route for the place and rejoining it at or before that point; past that point the trip is the same either way.

## 5. Opening hours and time zone

- `currentOpeningHours`: "The hours of operation for the next seven days (including today) incorporating any special opening hours." It is used rather than `regularOpeningHours` because holidays and other special hours are in it, and every arrival Fuelway asks about lies within those seven days (departures up to four days ahead). [Place](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places)
- Periods are "in the place-local timezone"; each point has `day` ("0 is Sunday"), `hour` (0–23) and `minute`. An empty, but not absent, `periods` "indicates a place that is never open". An always-open place is "an open period containing day with value 0, hour with value 0, and minute with value 0", and `close` is not set. [Place](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places)
- `utcOffsetMinutes`: "Number of minutes this place's timezone is currently offset from UTC." [Place](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places) "Currently": if a daylight-saving change falls between now and the arrival, the check can be an hour off. Not handled.
- `periods` may be truncated at the edges of the seven days ("Truncation occurs when the real hours are outside the times we are willing to return hours between"). [Place](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places) Fuelway checks the arrival's weekday and time against the periods.
- No `currentOpeningHours`, or no `utcOffsetMinutes`: kept and labelled "hours not listed".
- `businessStatus` values: `OPERATIONAL` ("operational, not necessarily open now"), `CLOSED_TEMPORARILY`, `CLOSED_PERMANENTLY`, `FUTURE_OPENING`. Only `OPERATIONAL` is kept. [Place](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places)

## 6. Not stated in the docs

- How a place that can't be routed to appears beyond "an empty entry" (for example, whether `legs` can hold one leg). Fuelway drops any place without two complete legs.
- Whether the legs are rounded. Fuelway subtracts the numbers as given and floors the result at zero (the planner refuses a negative detour).
