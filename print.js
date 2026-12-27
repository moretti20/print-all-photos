const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
let data = null;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

// Same photo in different sizes -> same key, so we print it once (the biggest copy).
function photoKey(u) {
  try {
    const x = new URL(u);
    let m = x.pathname.match(/\/images\/I\/([^._/]+)/); // Amazon
    if (m) return 'amz:' + m[1];
    if (/wfcdn\.com$/.test(x.hostname)) { // Wayfair: .../<folder>/<imageId>/<name>.jpg
      m = x.pathname.match(/\/(\d+)\/(\d+)\/[^/]+$/);
      if (m) return 'wf:' + m[2];
    }
    const p = decodeURIComponent(x.pathname)
      .replace(/[-_@](\d{2,4}x\d{2,4}|\d{2,4}w|\dx|thumb|thumbnail|small|medium|large|xl|sm|md|lg)(?=\.)/gi, '')
      .replace(/\/(w|h|s|width|height|size)[_=-]?\d{2,4}\//gi, '/');
    return x.hostname + p;
  } catch { return u; }
}

function loadImg(u) {
  return new Promise((res) => {
    const im = new Image();
    const t = setTimeout(() => res(null), 40000);
    im.referrerPolicy = 'no-referrer';
    im.onload = () => { clearTimeout(t); res(im); };
    im.onerror = () => { clearTimeout(t); res(null); };
    im.src = u;
  });
}

async function pickPhotos(urls) {
  const loaded = await Promise.all(urls.map(loadImg));
  const best = new Map();
  loaded.forEach((im, i) => {
    if (!im) return;
    const w = im.naturalWidth, h = im.naturalHeight;
    if (w < 250 || h < 180 || w / h > 5 || h / w > 5) return; // skip icons, logos, banners
    if (/wfcdn\.com/.test(urls[i]) && w === 513 && h === 321) return; // Wayfair's "Image unavailable" picture
    const k = photoKey(urls[i]);
    const prev = best.get(k);
    if (!prev) best.set(k, { url: urls[i], area: w * h, order: i });
    else if (w * h > prev.area) Object.assign(prev, { url: urls[i], area: w * h });
  });
  return [...best.values()].sort((a, b) => a.order - b.order);
}

let galleryPhotos = [], extraPhotos = [];
let removed = new Set();
let perPage = 4;

function makeImg(url) {
  const img = el('img');
  img.referrerPolicy = 'no-referrer';
  img.src = url;
  return img;
}

function removeBtn(p) {
  const x = el('button', '✕', 'remove');
  x.title = "Don't print this photo";
  x.onclick = () => { removed.add(p.url); renderPhotos(); };
  return x;
}

function renderPhotos() {
  let list = $('showAll').checked
    ? galleryPhotos.concat(extraPhotos.filter((p) => !galleryPhotos.some((g) => photoKey(g.url) === photoKey(p.url))))
    : galleryPhotos.slice();
  list = list.filter((p) => !removed.has(p.url));

  // First photo goes big on page 1 next to the measurements.
  const hero = $('hero');
  hero.innerHTML = '';
  const first = list.shift();
  if (first) hero.append(makeImg(first.url), removeBtn(first));

  // The rest: one fixed-size sheet per printed page.
  const box = $('photos');
  box.innerHTML = '';
  const title = (data && data.title) || '';
  for (let i = 0; i < list.length; i += perPage) {
    const page = el('section', null, 'ppage');
    page.append(el('div', `${title} — photos ${i + 1}–${Math.min(i + perPage, list.length)} of ${list.length}`, 'ppage-title'));
    const grid = el('div', null, 'pgrid n' + perPage);
    list.slice(i, i + perPage).forEach((p, j) => {
      const f = el('figure');
      f.append(makeImg(p.url), removeBtn(p), el('figcaption', `Photo ${i + j + 1}`));
      grid.append(f);
    });
    page.append(grid);
    box.append(page);
  }
  const n = list.length + (first ? 1 : 0);
  $('status').textContent = n + (n === 1 ? ' photo' : ' photos') + ' ready to print';
}

const dimKey = /dimension|overall|width|height|depth|length|weight|diameter|seat|arm height|clearance|capacity|door width|size/i;
const notDim = /material|warranty|type|color|colour|style|finish|fill|cushion|pattern|shape/i;
const isDim = (k) => dimKey.test(k) && !notDim.test(k);

function renderDetails(d) {
  const groups = d.groups || [];
  $('title').textContent = d.title || '';
    $('price').textContent = d.price || '';
  if (d.color) { $('color').textContent = 'Color: ' + d.color; $('color').hidden = false; }
  if (d.stock) {
    const s = $('stock');
    const out = /out of stock|unavailable|sold out|discontinued|not available/i.test(d.stock);
    s.textContent = (d.inStock ? '✓ ' : out ? '✕ ' : '') + d.stock;
    s.className = 'stock ' + (d.inStock ? 'in' : out ? 'out' : 'other');
    s.hidden = false;
  }
  const site = (d.host || '').replace(/^www\./, '');
  $('source').textContent = site + ' · printed ' + new Date().toLocaleDateString();

  // Key measurements box (overall size first).
  const dimRows = [];
  groups.forEach((g) => g.rows.forEach((r) => { if (isDim(r[0])) dimRows.push(r); }));
  dimRows.sort((a, b) => (/overall/i.test(b[0]) ? 1 : 0) - (/overall/i.test(a[0]) ? 1 : 0));
  const key = dimRows.slice(0, 9);
  const kd = $('keydims');
  if (key.length || d.lines.length) {
    kd.append(el('h2', 'Measurements'));
    const t = el('table');
    if (key.length) key.forEach(([k, v]) => { const tr = el('tr'); tr.append(el('td', k), el('td', v)); t.append(tr); });
    else d.lines.slice(0, 10).forEach((s) => { const tr = el('tr'); const td = el('td', s); td.colSpan = 2; tr.append(td); t.append(tr); });
    kd.append(t);
  } else {
    kd.closest('.hero-row').classList.add('nodims');
  }
  const shown = new Set(key.map((r) => r.join('|')));

  if (d.bullets.length) {
    const b = $('bullets');
    b.append(el('h2', 'About this item', 'sec'));
    const ul = el('ul');
    d.bullets.forEach((s) => ul.append(el('li', s)));
    b.append(ul);
  }

  const gbox = $('groups');
  const rest = groups.map((g) => ({ title: g.title, rows: g.rows.filter((r) => !shown.has(r.join('|'))) })).filter((g) => g.rows.length);
  if (rest.length) {
    gbox.before(el('h2', 'Specifications', 'sec specs-h'));
    rest.forEach((g) => {
      const card = el('div', null, 'group');
      card.append(el('h3', g.title));
      const t = el('table');
      g.rows.forEach(([k, v]) => { const tr = el('tr'); tr.append(el('td', k), el('td', v)); t.append(tr); });
      card.append(t);
      gbox.append(card);
    });
  } else {
    $('showSpecs').parentElement.hidden = true;
  }

  if (!d.bullets.length && !rest.length && d.description) {
    $('desc').append(el('h2', 'Description', 'sec'), el('p', d.description));
  }
}

async function main() {
  if (params.get('error')) {
    $('toolbar').style.display = 'none';
    $('sheet').innerHTML = '';
    $('sheet').append(el('p', "Sorry — this page can't be read. Open the product page (Amazon, Wayfair, etc.) and click the printer button again. " +
      "(Chrome doesn't allow extensions on its own pages, like the Chrome Web Store or new-tab page.)", 'msg'));
    return;
  }
  const job = params.get('job');
  const all = await chrome.storage.session.get(null);
  data = all[job];
  const old = Object.keys(all).filter((k) => k.startsWith('job-') && k !== job);
  if (old.length) chrome.storage.session.remove(old);
  if (!data) {
    $('sheet').innerHTML = '';
    $('sheet').append(el('p', 'Nothing to show. Go back to the product page and click the printer button again.', 'msg'));
    $('status').textContent = '';
    return;
  }
  document.title = data.title || data.host;
  renderDetails(data);

  galleryPhotos = await pickPhotos(data.gallery);
  extraPhotos = data.strict ? [] : await pickPhotos(data.others);
  if (galleryPhotos.length < 2 && !data.strict) { galleryPhotos = extraPhotos; extraPhotos = []; }
  if (!extraPhotos.length) $('showAll').parentElement.hidden = true;
  perPage = +$('layout').value;
  renderPhotos();

  if (!sessionStorage.getItem('printed-' + job)) {
    sessionStorage.setItem('printed-' + job, '1');
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    setTimeout(() => window.print(), 300);
  }
}

$('printBtn').onclick = () => window.print();
$('layout').onchange = (e) => { perPage = +e.target.value; renderPhotos(); };
$('showAll').onchange = renderPhotos;
$('showSpecs').onchange = (e) => document.body.classList.toggle('nospecs', !e.target.checked);

main();
