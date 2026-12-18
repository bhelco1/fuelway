'use strict';
// Saved cars (plan 9.4): the list of cars, the chosen one, and the rules for adding, editing and deleting them. Pure:
// each bridge (src/main.js on desktop, mobile/bridge-core.js on phones) keeps the state as JSON and calls createCarsApi.
// A state is { cars: [{ id, name, tank, mpg, fuel }], chosen: id or null, note: true while "My car" was made from the
// last trip's settings and not yet edited or added to }.

const NAME_MAX = 30;
const FUELS = { regular: 'Regular', midgrade: 'Mid-grade', premium: 'Premium', diesel: 'Diesel' };
const MESSAGES = {
  name: 'Give this car a name.',
  long: 'Keep the name to 30 characters.',
  taken: name => `You already have a car called ${name}.`,
  tank: 'Enter the tank size.',
  mpg: 'Enter the MPG.',
};
const LIMITS = { tank: [1, 500], mpg: [1, 150] };

const number = v => (v === '' || v == null ? NaN : Number(v));
const inRange = (n, [lo, hi]) => Number.isFinite(n) && n >= lo && n <= hi;
const short = n => n.toFixed(1).replace(/\.0$/, '');

// "26 gal · 17 MPG · Diesel"; a trailing ".0" is dropped (13.2 stays 13.2).
const summary = car => `${short(car.tank)} gal · ${short(car.mpg)} MPG · ${FUELS[car.fuel] || FUELS.regular}`;

// Checks a car typed into Add a car or Edit car against the other cars (editing: its id, so it may keep its own name).
// Returns { car } or { errors: { name?, tank?, mpg? } } with the message for each bad field.
function validate(draft, cars, editing = null) {
  const name = String((draft && draft.name) || '').trim();
  const tank = number(draft && draft.tank), mpg = number(draft && draft.mpg);
  const errors = {};
  const same = cars.find(c => c.id !== editing && c.name.toLowerCase() === name.toLowerCase());
  if (!name) errors.name = MESSAGES.name;
  else if (name.length > NAME_MAX) errors.name = MESSAGES.long;
  else if (same) errors.name = MESSAGES.taken(same.name);
  if (!inRange(tank, LIMITS.tank)) errors.tank = MESSAGES.tank;
  if (!inRange(mpg, LIMITS.mpg)) errors.mpg = MESSAGES.mpg;
  if (Object.keys(errors).length) return { errors };
  return { car: { name, tank, mpg, fuel: FUELS[draft.fuel] ? draft.fuel : 'regular' } };
}

const usable = c => c && typeof c.id === 'string' && typeof c.name === 'string' && inRange(c.tank, LIMITS.tank) && inRange(c.mpg, LIMITS.mpg) && FUELS[c.fuel];

// The state from what a bridge has stored (null when nothing is) and the last trip's inputs. With nothing stored yet,
// a last trip with a tank and MPG becomes one car, "My car", chosen (Bobby, 2026-12-17); `fresh` says the state is new
// and must be stored, so this happens once. Once stored, even an empty list stays empty.
function load(saved, lastInputs) {
  if (saved && Array.isArray(saved.cars)) {
    const cars = saved.cars.filter(usable);
    const chosen = cars.some(c => c.id === saved.chosen) ? saved.chosen : cars.length ? cars[0].id : null;
    return { state: { cars, chosen, note: !!saved.note && cars.length > 0 }, fresh: false };
  }
  const last = lastInputs || {};
  const tank = number(last.tank), mpg = number(last.mpg);
  if (inRange(tank, LIMITS.tank) && inRange(mpg, LIMITS.mpg)) {
    const car = { id: 'c1', name: 'My car', tank, mpg, fuel: FUELS[last.fuel] ? last.fuel : 'regular' };
    return { state: { cars: [car], chosen: car.id, note: true }, fresh: true };
  }
  return { state: { cars: [], chosen: null, note: false }, fresh: true };
}

const nextId = cars => 'c' + (cars.reduce((n, c) => Math.max(n, Number(c.id.slice(1)) || 0), 0) + 1);

// What the screen gets: each car with its summary line.
const view = s => ({ cars: s.cars.map(c => ({ ...c, summary: summary(c) })), chosen: s.chosen, note: s.note });

// The car list kept through read() and write(state); lastInputs() gives the last trip's inputs for the first load.
function createCarsApi({ read, write, lastInputs }) {
  const current = () => {
    const { state, fresh } = load(read(), lastInputs());
    if (fresh) write(state);
    return state;
  };
  const commit = s => { write(s); return view(s); };
  return {
    getCars() { return view(current()); },
    // Adds a car (id null) or changes one, and chooses it. { ok: false, errors } when a field is wrong.
    saveCar(draft, id = null) {
      const s = current();
      if (id != null && !s.cars.some(c => c.id === id)) return { ok: false, errors: {} };
      const { car, errors } = validate(draft, s.cars, id);
      if (errors) return { ok: false, errors };
      const saved = { id: id == null ? nextId(s.cars) : id, ...car };
      const cars = id == null ? [...s.cars, saved] : s.cars.map(c => (c.id === id ? saved : c));
      return { ok: true, id: saved.id, ...commit({ cars, chosen: saved.id, note: false }) };
    },
    // Deletes a car at once; the first car left is chosen.
    deleteCar(id) {
      const s = current(), cars = s.cars.filter(c => c.id !== id);
      return commit({ cars, chosen: cars.some(c => c.id === s.chosen) ? s.chosen : cars.length ? cars[0].id : null, note: false });
    },
    chooseCar(id) {
      const s = current();
      return commit({ ...s, chosen: s.cars.some(c => c.id === id) ? id : s.chosen });
    },
  };
}

module.exports = { NAME_MAX, FUELS, MESSAGES, summary, validate, load, createCarsApi };
