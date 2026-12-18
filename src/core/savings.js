'use strict';
// What you saved (plan 9.3): the plan's cost at the pump against filling up at typical prices near each place you buy fuel.
// Removable: see README, "What you saved". Pure, no requests: it uses only the stations each stop's search already found.

const { stationPrice, median } = require('./prices');

const MIN_STATIONS = 3, MIN_SAVED = 1;

// The typical price around one place you buy fuel: the median fresh listed price of the stations its search found.
function nearbyPrices(stations, fuel, now) {
  const prices = stations.map(s => stationPrice(s.fuelPrices, fuel, now)).filter(Boolean).map(p => p.price);
  return { nearbyMedian: prices.length ? median(prices) : null, nearbyCount: prices.length };
}

// { saved, typicalCost } when the plan costs at least $1 less than typical prices and every place you buy fuel (fuel stops and
// fill-ups at food stops) has a median from at least 3 priced stations; otherwise null: never a "you'd pay more", never a guess.
function savings(plan) {
  const bought = [...plan.stops.filter(s => s.kind !== 'stop'), ...plan.stops.map(s => s.fillUp).filter(f => f && f.status === 'filled')];
  if (!bought.length || bought.some(b => !(b.nearbyCount >= MIN_STATIONS))) return null;
  const typicalCost = bought.reduce((a, b) => a + b.gallons * b.nearbyMedian, 0);
  const saved = typicalCost - bought.reduce((a, b) => a + b.cost, 0);
  return saved >= MIN_SAVED ? { saved, typicalCost } : null;
}

module.exports = { MIN_STATIONS, MIN_SAVED, nearbyPrices, savings };
