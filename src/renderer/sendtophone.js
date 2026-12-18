'use strict';
// Send to phone: shows the trip as Google Maps link(s) with the fuel stops built in.
// Desktop: a QR code to scan with the phone's camera, plus Copy link. Phone app: an Open button.
// Self-contained; app.js only announces 'fuelway:planned' / 'fuelway:cleared'.
(() => {
  const api = window.fuelway;
  const $ = id => document.getElementById(id);
  const phone = api.platform === 'phone';
  const btn = $('sendPhone'), panel = $('sendPanel');
  let links = [];

  btn.textContent = phone ? '↗ Open in Google Maps' : '📱 Send to phone';
  document.addEventListener('fuelway:planned', e => { links = (e.detail && e.detail.routeLinks) || []; btn.hidden = !links.length; });
  document.addEventListener('fuelway:cleared', () => { links = []; btn.hidden = true; panel.hidden = true; });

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
      }
      return leg;
    });
    $('sendLegs').replaceChildren(...legs);
    $('sendLegs').classList.toggle('multi', many && !phone); // desktop: codes side by side
    panel.querySelector('.sheet').classList.toggle('wide', many && !phone);
    panel.hidden = false;
  };

  $('closeSend').onclick = () => { panel.hidden = true; };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') panel.hidden = true; });
})();
