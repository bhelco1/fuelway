'use strict';
// Send to phone: shows the trip as Google Maps link(s) with the fuel stops built in.
// Desktop: a QR code to scan with the phone's camera, plus Copy link. Phone app: an Open button.
// Self-contained; app.js only announces 'fuelway:planned' / 'fuelway:cleared'.
(() => {
  const api = window.fuelway;
  const $ = id => document.getElementById(id);
  const phone = api.platform === 'phone';
  const btn = $('sendPhone'), panel = $('sendPanel');
  let links = [], trip = null;
  const canPrint = !phone && api.canPrint !== false;

  btn.textContent = phone ? '↗ Open in Google Maps' : '📱 Send to phone';
  document.addEventListener('fuelway:planned', e => { trip = e.detail || null; links = (trip && trip.routeLinks) || []; btn.hidden = !links.length; });
  document.addEventListener('fuelway:cleared', () => { links = []; trip = null; btn.hidden = true; panel.hidden = true; document.body.classList.remove('print-qr'); });

  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };

  // Squares are a whole number of pixels (sharp edges scan far better), sized to fit maxPx.
  function qrSvg(url, maxPx) {
    const qr = window.qrcode(0, 'L'); // auto size; low error correction = fewer, bigger squares (fine on a screen)
    qr.addData(url); qr.make();
    const cellSize = Math.max(2, Math.floor(maxPx / (qr.getModuleCount() + 8)));
    const box = el('div', 'qr');
    box.innerHTML = qr.createSvgTag({ cellSize, margin: 4 * cellSize }); // margin is in pixels: 4 squares of white border (QR standard). Generated markup, no user text
    return box;
  }

  async function copy(url, note) {
    try {
      if (api.copyText) await api.copyText(url); else await navigator.clipboard.writeText(url);
      note.textContent = 'Copied';
    } catch { note.textContent = 'Couldn\'t copy'; }
    setTimeout(() => { note.textContent = ''; }, 2500);
  }

  btn.onclick = () => {
    const many = links.length > 1;
    $('sendHow').textContent = (phone
      ? 'Opens the trip in Google Maps with your fuel stops on the route.'
      : 'Scan with your phone\'s camera to open the trip in Google Maps, with your fuel stops on the route.')
      + (many ? ` Google Maps links hold up to 9 stops, so this trip is in ${links.length} parts. Open the next part when you reach its first stop.` : '');
    const legs = links.map(l => {
      const leg = el('div', 'leg');
      if (many) leg.append(el('h3', null, l.label));
      if (phone) {
        const a = el('a', 'open', many ? 'Open this part in Google Maps' : 'Open in Google Maps');
        a.href = l.url; a.target = '_blank'; a.rel = 'noopener';
        leg.append(a);
      } else {
        leg.append(qrSvg(l.url, 340));
        const c = el('button', 'textbutton copy', 'Copy link'); c.type = 'button'; c.style.display = 'inline-block';
        const note = el('span', 'copied');
        c.onclick = () => copy(l.url, note);
        leg.append(c, note);
        leg.append(printDetails(l));
      }
      return leg;
    });
    $('sendLegs').replaceChildren(...legs);
    $('sendLegs').classList.toggle('multi', many && !phone); // desktop: codes side by side
    panel.querySelector('.sheet').classList.toggle('wide', many && !phone);
    $('printSend').hidden = !canPrint;
    panel.hidden = false;
  };

  // Printed sheet for the car: which stations each code covers, so you know which one to scan next.
  // Fuel stops carry their number in the fuel plan; an extra stop (kind 'stop', from Stops along the way) is unnumbered
  // there, so it is marked "Your stop" here. A link's numbers count every stop in trip order.
  const extra = number => !!(trip && trip.stops && trip.stops[number - 1] && trip.stops[number - 1].kind === 'stop');
  const fuelNumber = number => trip.stops.slice(0, number).filter(s => s.kind !== 'stop').length;
  function printDetails(l) {
    const box = el('div', 'print-only legstops');
    const end = p => (!p.number ? p.name : extra(p.number) ? `your stop, ${p.name}` : `stop ${fuelNumber(p.number)}, ${p.name}`);
    box.append(el('p', null, 'From ' + end(l.start)));
    if (l.stops.length) {
      const ol = el('ol');
      l.stops.forEach(s => {
        const li = el('li', null, (extra(s.number) ? 'Your stop: ' : '') + (s.address ? `${s.name}, ${s.address}` : s.name));
        if (extra(s.number)) li.className = 'extra'; else li.value = fuelNumber(s.number); // same stop numbers as the fuel plan
        ol.append(li);
      });
      box.append(ol);
    }
    box.append(el('p', null, 'To ' + end(l.end)));
    return box;
  }
  $('printSend').onclick = () => {
    const from = trip && trip.from ? trip.from.address || trip.from.name : '';
    const to = trip && trip.to ? trip.to.address || trip.to.name : '';
    $('sendPrintHead').textContent = `Fuelway: ${from} → ${to} · printed ${new Date().toLocaleDateString()}`;
    document.body.classList.add('print-qr'); // print CSS shows only the codes while this is set
    window.print();
  };
  const endPrint = () => document.body.classList.remove('print-qr');
  window.addEventListener('afterprint', endPrint);
  $('closeSend').onclick = () => { panel.hidden = true; endPrint(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { panel.hidden = true; endPrint(); } });
})();
