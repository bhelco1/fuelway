'use strict';
// Fuel price handling for Google Places fuelOptions data.
// Google reports US prices per US liquid gallon.

const FUEL_TYPES = {
  regular: { label: 'Regular', google: ['REGULAR_UNLEADED'] },
  midgrade: { label: 'Midgrade', google: ['MIDGRADE'] },
  premium: { label: 'Premium', google: ['PREMIUM'] },
  diesel: { label: 'Diesel', google: ['DIESEL'] },
};

const MAX_PRICE_AGE_DAYS = 10;

function moneyToNumber(m) {
  if (!m) return NaN;
  return Number(m.units || 0) + Number(m.nanos || 0) / 1e9;
}

// Returns { price, updateTime } for the chosen fuel, or null if the station has no recent listed price.
function stationPrice(fuelPrices, fuel, now = Date.now()) {
  const wanted = (FUEL_TYPES[fuel] || FUEL_TYPES.regular).google;
  for (const type of wanted) {
    const entry = (fuelPrices || []).find(p => p.type === type);
    if (!entry) continue;
    const price = moneyToNumber(entry.price);
    if (!(price > 0.5 && price < 20)) continue; // reject obviously bad data
    if (entry.updateTime) {
      const ageDays = (now - Date.parse(entry.updateTime)) / 86400000;
      if (ageDays > MAX_PRICE_AGE_DAYS) continue;
    }
    return { price, updateTime: entry.updateTime || null };
  }
  return null;
}

function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

module.exports = { FUEL_TYPES, MAX_PRICE_AGE_DAYS, moneyToNumber, stationPrice, median };
