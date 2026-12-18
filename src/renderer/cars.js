'use strict';
// Saved cars (plan 9.4; design: canvas handoff v2, item 1). The "Car" picker under YOUR VEHICLE, its Edit button and
// summary line, and the Add a car / Edit car pop-up. The list lives in the bridge (window.fuelway getCars, saveCar,
// deleteCar, chooseCar; rules in src/core/cars.js). app.js asks window.fuelwayCars.forPlan() for the chosen car's tank,
// MPG and fuel when Plan my trip is pressed. Removable: see README, "Saved cars".
(() => {
  const $ = id => document.getElementById(id);
  const api = window.fuelway;
  const NEW = 'new';
  const FIELDS = [['name', 'carName'], ['tank', 'carTank'], ['mpg', 'carMpg']];
  let state = { cars: [], chosen: null, note: false };
  let editing = null; // the id of the car in Edit car, or null in Add a car
  let waiting = null; // Add your car first: resolves Plan my trip's wait with the car saved, or null on Cancel
  let back = null; // where focus goes when the pop-up closes

  const chosen = () => state.cars.find(c => c.id === state.chosen) || null;
  const option = (value, text, extra = {}) => Object.assign(document.createElement('option'), { value, textContent: text, ...extra });

  function draw() {
    const select = $('car'), car = chosen();
    if (car) select.replaceChildren(...state.cars.map(c => option(c.id, c.name)), option(NEW, 'Add new…'));
    // With no cars the only real option is "Add new…": a hidden placeholder before it lets choosing it fire a change.
    else select.replaceChildren(option('', 'Add new…', { disabled: true, hidden: true }), option(NEW, 'Add new…'));
    select.value = car ? car.id : '';
    $('carEdit').hidden = !car;
    if (car) $('carEdit').setAttribute('aria-label', 'Edit ' + car.name);
    $('carFacts').textContent = car ? car.summary : 'No car saved yet.';
    $('carNote').textContent = 'Your last settings are saved as My car. Edit to rename it.';
    $('carNote').hidden = !(car && state.note);
  }

  function showErrors(errors) {
    FIELDS.forEach(([k, id]) => {
      const input = $(id), msg = $(id + 'Error');
      msg.textContent = errors[k] || '';
      msg.hidden = !errors[k];
      if (errors[k]) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', msg.id); }
      else { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); }
    });
    const first = FIELDS.find(([k]) => errors[k]);
    if (first) $(first[1]).focus();
  }

  // mode: 'add', 'edit' (the chosen car) or 'first' (Plan my trip with no car).
  function open(mode) {
    const car = mode === 'edit' ? chosen() : null;
    editing = car ? car.id : null;
    back = mode === 'edit' ? $('carEdit') : mode === 'first' ? $('submit') : $('car');
    $('carTitle').textContent = mode === 'edit' ? 'Edit car' : mode === 'first' ? 'Add your car first' : 'Add a car';
    $('carTitle').classList.toggle('first', mode === 'first');
    $('carWhy').hidden = mode !== 'first';
    if (mode === 'first') $('carForm').setAttribute('aria-describedby', 'carWhy');
    else $('carForm').removeAttribute('aria-describedby');
    $('carDelete').hidden = !car;
    $('carName').value = car ? car.name : '';
    $('carTank').value = car ? String(car.tank) : '';
    $('carMpg').value = car ? String(car.mpg) : '';
    const fuel = car ? car.fuel : 'regular';
    document.querySelectorAll('input[name="carFuel"]').forEach(r => { r.checked = r.value === fuel; });
    showErrors({});
    $('carSheet').hidden = false;
    $('carName').focus();
  }

  function close(saved = null) {
    $('carSheet').hidden = true;
    draw(); // Cancel puts the picker back on the car it was on
    if (waiting) { const w = waiting; waiting = null; w(saved); }
    if (back && !back.hidden) back.focus();
  }

  const forPlanner = car => ({ tank: car.tank, mpg: car.mpg, fuel: car.fuel });

  $('car').addEventListener('change', async () => {
    const value = $('car').value;
    if (value === NEW) { open('add'); return; }
    state = await api.chooseCar(value);
    draw();
  });
  $('carEdit').addEventListener('click', () => open('edit'));
  $('carCancel').addEventListener('click', () => close());
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('carSheet').hidden) close(); });
  $('carDelete').addEventListener('click', async () => {
    state = await api.deleteCar(editing);
    back = chosen() ? $('carEdit') : $('car');
    close();
  });
  $('carForm').addEventListener('submit', async e => {
    e.preventDefault();
    const draft = {
      name: $('carName').value, tank: $('carTank').value, mpg: $('carMpg').value,
      fuel: (document.querySelector('input[name="carFuel"]:checked') || { value: 'regular' }).value,
    };
    const res = await api.saveCar(draft, editing);
    if (!res.ok) { showErrors(res.errors || {}); return; }
    state = { cars: res.cars, chosen: res.chosen, note: res.note };
    close(forPlanner(chosen()));
  });

  const ready = api.getCars().then(s => { state = s; draw(); });

  window.fuelwayCars = {
    // The chosen car's { tank, mpg, fuel } for a plan. With no car, Add your car first opens, and this waits for Save
    // (the car saved) or Cancel (null), so Save plans straight away.
    async forPlan() {
      await ready;
      const car = chosen();
      if (car) return forPlanner(car);
      if (waiting) return null; // already asking: that press plans
      return new Promise(resolve => { waiting = resolve; open('first'); });
    },
  };
})();
