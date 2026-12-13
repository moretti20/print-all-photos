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

function makeImg(url) {
  const img = el('img');
  img.referrerPolicy = 'no-referrer';
  img.src = url;
  return img;
}

function renderPhotos() {
  const list = $('showAll').checked
    ? galleryPhotos.concat(extraPhotos.filter((p) => !galleryPhotos.some((g) => photoKey(g.url) === photoKey(p.url))))
    : galleryPhotos.slice();

  // First photo goes big on page 1 (on Wayfair that's the dimensions diagram).
  const hero = $('hero');
  hero.innerHTML = '';
  const first = list.shift();
  if (first) {
    const x = el('button', '✕', 'remove');
    x.title = "Don't print this photo";
    x.onclick = () => { galleryPhotos = galleryPhotos.filter((p) => p !== first); extraPhotos = extraPhotos.filter((p) => p !== first); renderPhotos(); };
    hero.append(makeImg(first.url), x);
  }

  const box = $('photos');
  box.innerHTML = '';
  list.forEach((p, i) => {
    const f = el('figure');
    const x = el('button', '✕', 'remove');
    x.title = "Don't print this photo";
    x.onclick = () => { f.remove(); renumber(); };
    f.append(makeImg(p.url), x, el('figcaption', ''));
    box.append(f);
  });
  renumber();
}

function renumber() {
  const figs = [...$('photos').querySelectorAll('figure')];
  figs.forEach((f, i) => { f.querySelector('figcaption').textContent = `Photo ${i + 1} of ${figs.length}`; });
  $('photos').closest('.photos-wrap').hidden = figs.length === 0;
  const n = figs.length + ($('hero').querySelector('img') ? 1 : 0);
  $('status').textContent = n + (n === 1 ? ' photo' : ' photos') + ' ready to print';
}

const dimKey = /dimension|width|height|depth|length|weight|diameter|seat|arm|clearance|capacity|size/i;

function renderDetails(d) {
  const groups = d.groups || [];
  $('title').textContent = d.title || '';
  $('ptitle').textContent = d.title || '';
  $('price').textContent = d.price || '';
  const site = (d.host || '').replace(/^www\./, '');
  $('source').textContent = site + ' · printed ' + new Date().toLocaleDateString();

  // Key measurements box (overall size first).
  const dimRows = [];
  groups.forEach((g) => g.rows.forEach((r) => { if (dimKey.test(r[0])) dimRows.push(r); }));
  dimRows.sort((a, b) => (/overall/i.test(b[0]) ? 1 : 0) - (/overall/i.test(a[0]) ? 1 : 0));
  const key = dimRows.slice(0, 9);
  const kd = $('keydims');
  if (key.length || d.lines.length) {
    kd.append(el('h2', 'Measurements'));
    key.forEach(([k, v]) => { const r = el('div', null, 'row'); r.append(el('div', k, 'k'), el('div', v, 'v')); kd.append(r); });
    if (!key.length) d.lines.slice(0, 10).forEach((t) => { const r = el('div', null, 'row'); r.append(el('div', t, 'v')); kd.append(r); });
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
    gbox.before(el('h2', 'Specifications', 'sec'));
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
  renderPhotos();

  if (!sessionStorage.getItem('printed-' + job)) {
    sessionStorage.setItem('printed-' + job, '1');
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    setTimeout(() => window.print(), 300);
  }
}

$('printBtn').onclick = () => window.print();
$('layout').onchange = (e) => {
  document.body.classList.remove('per-1', 'per-2', 'per-4', 'per-6');
  document.body.classList.add('per-' + e.target.value);
};
$('showAll').onchange = renderPhotos;
$('showSpecs').onchange = (e) => document.body.classList.toggle('nospecs', !e.target.checked);

main();
