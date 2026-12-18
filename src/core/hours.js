'use strict';
// Opening hours from Places API (New): `currentOpeningHours` and `utcOffsetMinutes`. Used by Stops along the way (plan 5.4)
// and Open when you get there (plan 9.2). currentOpeningHours holds the next seven days in the place's local time, special
// hours included; an empty list means never open; an open with no close is always open.

const WEEK = 7 * 1440;
const HOURS_FIELDS = 'places.currentOpeningHours,places.utcOffsetMinutes';

const known = place => !!place && !!place.currentOpeningHours && Array.isArray(place.currentOpeningHours.periods) && Number.isFinite(place.utcOffsetMinutes);
const localMinute = (place, ms) => {
  const local = new Date(ms + place.utcOffsetMinutes * 60000);
  return local.getUTCDay() * 1440 + local.getUTCHours() * 60 + local.getUTCMinutes();
};
const at = p => p.day * 1440 + (p.hour || 0) * 60 + (p.minute || 0);
const periods = place => place.currentOpeningHours.periods.slice(0, 50).filter(p => p && p.open);

// Open at `arrival` (ms) by the place's listed hours: true, false, or null when hours or its UTC offset aren't listed.
function openAt(place, arrival) {
  if (!known(place)) return null;
  const m = localMinute(place, arrival);
  for (const p of periods(place)) {
    if (!p.close) return true;
    const o = at(p.open);
    let c = at(p.close);
    if (c <= o) c += WEEK;
    if ((m >= o && m < c) || (m + WEEK >= o && m + WEEK < c)) return true;
  }
  return false;
}

// Just the hours of a Places result, for keeping on a stop; null when they aren't usable.
const hoursOf = place => (known(place) ? { currentOpeningHours: place.currentOpeningHours, utcOffsetMinutes: place.utcOffsetMinutes } : null);

module.exports = { HOURS_FIELDS, openAt, hoursOf };
