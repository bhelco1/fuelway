# Weather API, NWS alerts and Places billing notes (row B0)

Research from the providers' own documentation, read on 2026-12-05. Every statement links to the page it came from. "Not stated in the docs" means the pages linked here do not say it. None of the Google pages read showed a "last updated" date.

## Summary for Bobby

- One trip costs about **150 Weather API calls**: up to 30 points × 5 pages of 24 hours each (5 days). [pageSize max 24](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup), [each successful request is billed](https://developers.google.com/maps/billing-and-pricing/sku-details/environment#weather-ess-sku) Measured once built (2026-12-07, #52, over the test fakes): about 75–90 calls for a 600-mile trip and at most about 210 for the longest (30 points × 7 pages), because each forecast must reach the last candidate departure, 4 days on, plus the drive.
- The first **10,000 calls a month are free**, then **$0.15 per 1,000**. That is about 66 full trips a month free, and about 2 cents a trip after that. [Pricing](https://developers.google.com/maps/billing-and-pricing/pricing#environment-pricing)
- That is plenty for personal use for a few people.
- It works with a plain API key, and the key can be restricted to the Weather API, like the other three APIs. [API key page](https://developers.google.com/maps/documentation/weather/get-api-key)
- The US is covered. It is not available in China, Cuba, Iran, North Korea, Syria or Vietnam. [Coverage](https://developers.google.com/maps/documentation/weather/coverage)
- Every field the plan needs is there: precipitation type and chance, thunderstorm chance, gusts, visibility, and the place's time zone (an IANA name, plus a UTC offset for each hour). [Hourly forecast](https://developers.google.com/maps/documentation/weather/hourly-forecast)
- **Nothing blocks the plan.** Two caveats: the forecast reaches at most 240 hours (10 days). The Weather API's own policies require an attribution line ("Source: Includes weather data from Google") wherever the data is shown. [Policies](https://developers.google.com/maps/documentation/weather/policies)
- NWS alerts are free, need no key, and need only a `User-Agent` header. [NWS API docs](https://www.weather.gov/documentation/services-web-api)

## 1. Google Weather API: hourly forecast

### Request

- Method and endpoint: `GET https://weather.googleapis.com/v1/forecast/hours:lookup`. [Reference](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup)
- Parameters ([reference](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup)):
  - `location` (required). The guide's example passes it as `location.latitude` and `location.longitude`. [Hourly forecast guide](https://developers.google.com/maps/documentation/weather/hourly-forecast)
  - `hours`: "a value from 1 to 240 (inclusive)", counted from the current hour; the default is 240.
  - `pageSize`: "a value from 1 to 24 (inclusive)"; the default is 24.
  - `pageToken`: the token from a previous response, used to get the next page.
  - `unitsSystem`: `METRIC` (the default) or `IMPERIAL`.
  - `languageCode`: the default is `en`.
- Units parameter name: the reference calls it `unitsSystem` ([reference](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup)), but the units page says "set `units_system` to `METRIC` or `IMPERIAL`" and shows `units_system=IMPERIAL` in its example. [Units page](https://developers.google.com/maps/documentation/weather/weather-units-systems)
- The API key is passed as a `key=` query parameter in the documented examples. [API key page](https://developers.google.com/maps/documentation/weather/get-api-key) Whether an `X-Goog-Api-Key` header also works (Fuelway uses that header for Places and Routes) is **not stated in the docs**.

### Paging and range

- Up to 240 hours of forecast. [Hourly forecast guide](https://developers.google.com/maps/documentation/weather/hourly-forecast)
- The maximum page size is 24 hours. [Reference](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup)
- Responses with more pages carry `nextPageToken`. To get the next page, send the same request again with that value as `pageToken`. [Hourly forecast guide](https://developers.google.com/maps/documentation/weather/hourly-forecast)
- A page token becomes invalid if weather data is missing for at least one hour in the requested period, and an invalid token returns an error. [Hourly forecast guide](https://developers.google.com/maps/documentation/weather/hourly-forecast)
- 5 days = 120 hours = **5 pages** (5 requests) per point at pageSize 24. 240 hours would be 10 pages. (Arithmetic from the limits above.)

### Response field paths

Top level: `forecastHours[]`, `timeZone`, `nextPageToken`. [Reference](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup)
Each `forecastHours[]` entry is a `ForecastHour`. [ForecastHour](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup#ForecastHour)

| Need | Path (inside `forecastHours[i]` unless marked) | Notes | Source |
|---|---|---|---|
| Precipitation type | `precipitation.probability.type` | Enum, "Optional" | [Precipitation](https://developers.google.com/maps/documentation/weather/reference/rest/v1/Precipitation) |
| Precipitation probability | `precipitation.probability.percent` | Integer 0 to 100 | [Precipitation](https://developers.google.com/maps/documentation/weather/reference/rest/v1/Precipitation) |
| Thunderstorm probability | `thunderstormProbability` | Integer 0 to 100. Omitted for Japan and South Korea | [ForecastHour](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup#ForecastHour) |
| Wind gust | `wind.gust.value`, `wind.gust.unit` | Unit `KILOMETERS_PER_HOUR` or `MILES_PER_HOUR`. Gust is omitted where unsupported (Japan, South Korea) | [Wind](https://developers.google.com/maps/documentation/weather/reference/rest/v1/Wind) |
| Visibility | `visibility.distance`, `visibility.unit` | Unit `KILOMETERS` or `MILES`. Empty object for Japan and South Korea | [Visibility](https://developers.google.com/maps/documentation/weather/reference/rest/v1/Visibility), [ForecastHour](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup#ForecastHour) |
| Temperature | `temperature.degrees`, `temperature.unit` | Unit `CELSIUS` or `FAHRENHEIT` | [Temperature](https://developers.google.com/maps/documentation/weather/reference/rest/v1/Temperature) |
| Condition | `weatherCondition.type`, `weatherCondition.description` (localized text), `weatherCondition.iconBaseUri` | | [WeatherCondition](https://developers.google.com/maps/documentation/weather/reference/rest/v1/WeatherCondition) |
| Hour start (UTC) | `interval.startTime` (`interval.endTime` is the exclusive end) | RFC 3339, "Z-normalized". The interval is one hour in UTC, rounded down to the hour | [Interval](https://developers.google.com/maps/documentation/weather/reference/rest/v1/Interval), [ForecastHour](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup#ForecastHour) |
| Local time of the hour | `displayDateTime` (year, month, day, hours, ...) with `displayDateTime.utcOffset` | utcOffset is whole seconds; the guide's sample shows `-28800s` | [DateTime](https://developers.google.com/maps/documentation/weather/reference/rest/v1/DateTime), [Hourly forecast guide](https://developers.google.com/maps/documentation/weather/hourly-forecast) |
| Time zone (top level) | `timeZone.id` (and optional `timeZone.version`) | IANA name, for example "America/New_York" | [TimeZone](https://developers.google.com/maps/documentation/weather/reference/rest/v1/TimeZone) |
| Daytime | `isDaytime` | Boolean: true between local sunrise (inclusive) and sunset (exclusive) | [ForecastHour](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup#ForecastHour) |

So the response carries **both** a time zone ID (top-level `timeZone.id`) and a per-hour UTC offset (`displayDateTime.utcOffset`). The DateTime type says that "at most one" of `timeZone` and `utcOffset` is set in a response. [DateTime](https://developers.google.com/maps/documentation/weather/reference/rest/v1/DateTime) The guide's sample shows the offset form inside `displayDateTime`. [Hourly forecast guide](https://developers.google.com/maps/documentation/weather/hourly-forecast)

### Units

Units come from `unitsSystem` (default `METRIC`). [Reference](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup), [Units page](https://developers.google.com/maps/documentation/weather/weather-units-systems)

| Quantity | METRIC | IMPERIAL |
|---|---|---|
| Temperature (also feels like, dew point, heat index, wind chill, wet bulb) | °C | °F |
| Precipitation, QPF, ice thickness | mm | in |
| Wind speed, wind gust | km/h | mph |
| Visibility | km | mi |
| Air pressure | mb | mb (not converted) |

Source: [Units page](https://developers.google.com/maps/documentation/weather/weather-units-systems).

### Enum values for snow, ice, freezing rain, sleet and thunderstorm

`precipitation.probability.type` (full list): `TYPE_UNSPECIFIED`, `NONE`, `SNOW`, `RAIN`, `LIGHT_RAIN`, `HEAVY_RAIN`, `RAIN_AND_SNOW`, `SLEET`, `FREEZING_RAIN`, `PRECIPITATION_TYPE_HAIL`. [Precipitation](https://developers.google.com/maps/documentation/weather/reference/rest/v1/Precipitation)

- Snow: `SNOW`, `RAIN_AND_SNOW`
- Sleet: `SLEET`
- Freezing rain: `FREEZING_RAIN`
- Hail: `PRECIPITATION_TYPE_HAIL`
- There is no "ice" or "thunderstorm" value in this enum.

`weatherCondition.type` values naming these hazards (general list; the long Japan/South Korea-only list is left out). [WeatherCondition](https://developers.google.com/maps/documentation/weather/reference/rest/v1/WeatherCondition)

- Snow: `LIGHT_SNOW_SHOWERS`, `CHANCE_OF_SNOW_SHOWERS`, `SCATTERED_SNOW_SHOWERS`, `SNOW_SHOWERS`, `HEAVY_SNOW_SHOWERS`, `LIGHT_TO_MODERATE_SNOW`, `MODERATE_TO_HEAVY_SNOW`, `SNOW`, `LIGHT_SNOW`, `HEAVY_SNOW`, `SNOWSTORM`, `SNOW_PERIODICALLY_HEAVY`, `HEAVY_SNOW_STORM`, `BLOWING_SNOW`, `RAIN_AND_SNOW`
- Hail: `HAIL`, `HAIL_SHOWERS`
- Thunderstorm: `THUNDERSTORM`, `THUNDERSHOWER`, `LIGHT_THUNDERSTORM_RAIN`, `SCATTERED_THUNDERSTORMS`, `HEAVY_THUNDERSTORM`. `SNOWSTORM` and `HEAVY_SNOW_STORM` are described as snow "with possible thunder and lightning".
- Wind: `WINDY`, `WIND_AND_RAIN`
- Ice, freezing rain, sleet: there is no general (non Japan/South Korea) condition type for these. `SLEET` exists only in the Japan/South Korea list. The precipitation-type enum above does carry `SLEET` and `FREEZING_RAIN`.

An `iceThickness` field also exists on each hour ("The forecasted ice thickness"). [ForecastHour](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup#ForecastHour)

## 2. Google Weather API: cost and access

- SKU: **Weather Usage** (Essentials), SKU ID 9DB8-727A-ACFE. The billable event is a "Successful request to the Weather API", covering `currentConditions`, `forecast.days`, `forecast.hours`, `history.hours` and `publicAlerts`. [SKU details](https://developers.google.com/maps/billing-and-pricing/sku-details/environment#weather-ess-sku)
- Price per 1,000 events (global list) ([pricing](https://developers.google.com/maps/billing-and-pricing/pricing#environment-pricing)):

  | Monthly events | USD per 1,000 |
  |---|---|
  | Free usage cap | 10,000 |
  | up to 100,000 | $0.15 |
  | 100,001 to 500,000 | $0.12 |
  | 500,001 to 1,000,000 | $0.09 |
  | 1,000,001 to 5,000,000 | $0.06 |
  | 5,000,000+ | $0.038 |

- Whether failed requests are billed: the SKU bills "successful" requests. [SKU details](https://developers.google.com/maps/billing-and-pricing/sku-details/environment#weather-ess-sku) Errors are not otherwise covered: the usage page does not say how they are billed. [Usage and billing](https://developers.google.com/maps/documentation/weather/usage-and-billing)
- Each page is its own request (the next page is "the same request" with `pageToken` added). [Hourly forecast guide](https://developers.google.com/maps/documentation/weather/hourly-forecast) Whether a page counts as a separate billable event beyond being a successful request is **not stated in the docs**.
- Last-updated date of the pricing page: not shown on the page.
- Billing: "To use the Weather API, you must enable billing on each of your projects." [Usage and billing](https://developers.google.com/maps/documentation/weather/usage-and-billing) The FAQ says "A valid billing account is required". [FAQ](https://developers.google.com/maps/documentation/weather/faq) No separate agreement is mentioned on these pages.
- Authentication: requests carry an API key or an OAuth token. A key can have API restrictions, with Weather API selectable in the console's API restrictions list. [API key page](https://developers.google.com/maps/documentation/weather/get-api-key)
- Coverage: hourly forecast is not available for China, Cuba, Iran, North Korea, Syria and Vietnam. Japan and South Korea data come from Weathernews Inc. For Indonesia it is "available for internal usage only". The US is covered. [Coverage](https://developers.google.com/maps/documentation/weather/coverage) Unsupported locations return a 404 ("Information is unavailable for this location..."). [FAQ](https://developers.google.com/maps/documentation/weather/faq)
- Rate limit: "a default rate limit of 6,000 queries per minute". [FAQ](https://developers.google.com/maps/documentation/weather/faq) Per-day caps can be set by lowering the per-day quota in the Cloud console. [Manage costs](https://developers.google.com/maps/billing-and-pricing/manage-costs#quotas)
- Caching: the policies page defers to the Service Specific Terms for "field-specific caching periods". [Policies](https://developers.google.com/maps/documentation/weather/policies) The FAQ also says to respect the caching terms. [FAQ](https://developers.google.com/maps/documentation/weather/faq) The terms page did not load in my fetch tool, so the allowed caching period (and whether the plan's 30-minute cache is within it) is **not established**.
- Attribution: data shown must carry "Source: Includes weather data from Google", near the top or bottom of the content and in the same visual container. [Policies](https://developers.google.com/maps/documentation/weather/policies)

## 3. US National Weather Service: active alerts for a point

- Request: `GET https://api.weather.gov/alerts/active?point={lat},{lon}`. `point` is a query parameter, "Point (latitude,longitude)", with pattern `^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$`. It cannot be combined with `area`, `region`, `region_type` or `zone`. [OpenAPI spec](https://api.weather.gov/openapi.json)
- Other filters on `/alerts/active` include `event` (event names), `message_type` (alert, update, cancel), `severity`, `urgency`, `certainty` and `status`. [OpenAPI spec](https://api.weather.gov/openapi.json)
- `/alerts/active` "redirects internally to the root /alerts endpoint with the "active=true" parameter". [NWS API docs](https://www.weather.gov/documentation/services-web-api)
- Response types: `application/geo+json`, `application/ld+json`, `application/atom+xml`. [OpenAPI spec](https://api.weather.gov/openapi.json)

### Fields (each alert's properties, per the Alert schema)

Source for this table: [OpenAPI spec](https://api.weather.gov/openapi.json).

| Need | Field | Spec says |
|---|---|---|
| Event name | `event` | "The text denoting the type of the subject event of the alert message." |
| Severity | `severity` | Enum: Extreme, Severe, Moderate, Minor, Unknown |
| Onset | `onset` | "The expected time of the beginning of the subject event". Nullable date-time |
| Ends | `ends` | "The expected end time of the subject event". Nullable date-time |
| Expires | `expires` | "The expiry time of the information of the alert message." |
| Effective | `effective` | "The effective time of the information of the alert message." |
| Area | `areaDesc` (text); `affectedZones` (API links to zones); the GeoJSON Feature's `geometry` | |
| Message type | `messageType` | Enum: Alert, Update, Cancel, Ack, Error |

Also present: `status` (Actual, Exercise, System, Test, Draft), `urgency`, `certainty`, `headline`. [OpenAPI spec](https://api.weather.gov/openapi.json)

Which time to use for "active at a time": **not stated in the docs**. The spec only says `onset`/`ends` describe the event and `effective`/`expires` describe the message. [OpenAPI spec](https://api.weather.gov/openapi.json)

### Headers, rate and key

- "A User Agent is required to identify your application." The string should be unique to the app. Contact details (website or email) are optional but let NWS reach you. Example: `User-Agent: (myweatherapp.com, contact@myweatherapp.com)`. [NWS API docs](https://www.weather.gov/documentation/services-web-api)
- The spec's security schemes: `User-Agent` header ("We require that all consumers of the API include a User-Agent header"). There is also an `API-Key` header that is being tested "on certain endpoints". [OpenAPI spec](https://api.weather.gov/openapi.json) The docs page says the User-Agent "will be replaced with an API key in the future". [NWS API docs](https://www.weather.gov/documentation/services-web-api) No key is needed today.
- Rate: "The rate limit is not public information, but allows a generous amount for typical use." When exceeded, requests return an error and "may be retried after the limit clears (typically within 5 seconds)". [NWS API docs](https://www.weather.gov/documentation/services-web-api)

### Event names (as listed by NWS)

Source for every name below: the "Hazard / Weather Event" table in the [NWS map help page](https://www.weather.gov/help-map).

- Warnings in plan 5.2: `Winter Storm Warning`, `Blizzard Warning`, `Ice Storm Warning`, `High Wind Warning`.
- Other road-relevant warnings in the same table: `Snow Squall Warning`, `Lake Effect Snow Warning`, `Extreme Wind Warning`, `Dust Storm Warning`, `Blowing Dust Warning`, `Extreme Cold Warning`, `Severe Thunderstorm Warning`, `Tornado Warning`, `Flash Flood Warning`.
- Advisories in the same table: `Winter Weather Advisory`, `Wind Advisory`, `Dense Fog Advisory`, `Freezing Fog Advisory`, `Blowing Dust Advisory`, `Dust Advisory`, `Cold Weather Advisory`, `Dense Smoke Advisory`, `Flood Advisory`, `Lake Wind Advisory`, `Brisk Wind Advisory`, `Avalanche Advisory`. "Freezing Rain Advisory" is **not** in the table.

## 4. Places API (New): Text Search billing by field

A request is "billed at the highest SKU applicable to your request". [Places usage and billing](https://developers.google.com/maps/documentation/places/web-service/usage-and-billing)

Field-to-SKU, from the field mask section of [Text Search (New)](https://developers.google.com/maps/documentation/places/web-service/text-search):

| Field | Text Search SKU |
|---|---|
| `places.id` | Essentials (IDs Only) |
| `places.displayName`, `places.formattedAddress`, `places.location`, `places.googleMapsUri`, `places.businessStatus` | Pro |
| `places.rating`, `places.userRatingCount`, `places.regularOpeningHours`, `places.currentOpeningHours` | Enterprise |
| `places.fuelOptions`, `routingSummaries` | Enterprise + Atmosphere |

- The current `STATION_FIELDS` (`src/core/google.js` line 32) has `places.fuelOptions` and `routingSummaries`, so it is already billed as **Text Search Enterprise + Atmosphere**. Adding rating, review count or opening hours to it would not change its SKU (highest SKU applies). [Text Search (New)](https://developers.google.com/maps/documentation/places/web-service/text-search), [Places usage and billing](https://developers.google.com/maps/documentation/places/web-service/usage-and-billing)
- A stops search (plan 5.4) asking for rating, review count and hours **without** `routingSummaries` would bill as Enterprise; with `routingSummaries` (needed for the added-drive-time rule) it bills as Enterprise + Atmosphere. [Text Search (New)](https://developers.google.com/maps/documentation/places/web-service/text-search)
- Prices, first paid tier (cap to 100,000 events), and the free monthly cap for each SKU ([pricing](https://developers.google.com/maps/billing-and-pricing/pricing)):

  | SKU | Free cap per month | USD per 1,000 |
  |---|---|---|
  | Text Search Essentials (IDs Only) | Unlimited | - |
  | Text Search Pro | 5,000 | $32.00 |
  | Text Search Enterprise | 1,000 | $35.00 |
  | Text Search Enterprise + Atmosphere | 1,000 | $40.00 |

  Enterprise to Enterprise + Atmosphere costs $5.00 more per 1,000. Each SKU has its own free cap. [Pricing](https://developers.google.com/maps/billing-and-pricing/pricing)

## Open questions

1. Allowed caching period for Weather API data (Service Specific Terms page did not load). Check before B3 fixes the 30-minute cache. [Policies](https://developers.google.com/maps/documentation/weather/policies)
2. Whether the Weather API accepts the key in an `X-Goog-Api-Key` header, as Fuelway sends it for Places and Routes. The docs only show `key=`. [API key page](https://developers.google.com/maps/documentation/weather/get-api-key) B6 (real key) can settle this.
3. `unitsSystem` (reference) vs `units_system` (units page). B6 can confirm which the server accepts. [Reference](https://developers.google.com/maps/documentation/weather/reference/rest/v1/forecast.hours/lookup), [Units page](https://developers.google.com/maps/documentation/weather/weather-units-systems)
4. NWS "active at a time": the docs do not say whether to use `onset`/`ends` or `effective`/`expires`. B4 must choose, and should also handle a null `ends`. [OpenAPI spec](https://api.weather.gov/openapi.json)
5. The attribution line Google requires on displayed weather data is not in the plan's mockup yet. [Policies](https://developers.google.com/maps/documentation/weather/policies)
