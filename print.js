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
    const t = setTimeout(() => res(null), 15000);
    im.referrerPolicy = 'no-referrer';
    im.onload = () => { clearTimeout(t); res(im); };
    im.onerror = () => { clearTimeout(t); res(null); };
    im.src = u;
  });
}

async function pickPhotos(urls) {
  const loaded = await Promise.all(urls.map(loadImg));
  const best = new Map(); // key -> {url, area, order}
  loaded.forEach((im, i) => {
    if (!im) return;
    const w = im.naturalWidth, h = im.naturalHeight;
    if (w < 250 || h < 180 || w / h > 5 || h / w > 5) return; // skip icons, logos, banners
    const k = photoKey(urls[i]);
    const prev = best.get(k);
    if (!prev) best.set(k, { url: urls[i], area: w * h, order: i, w, h });
    else if (w * h > prev.area) Object.assign(prev, { url: urls[i], area: w * h, w, h });
  });
  return [...best.values()].sort((a, b) => a.order - b.order);
}

let galleryPhotos = [], extraPhotos = [];

function renderPhotos() {
  const box = $('photos');
  box.innerHTML = '';
  const list = $('showAll').checked
    ? galleryPhotos.concat(extraPhotos.filter((p) => !galleryPhotos.some((g) => photoKey(g.url) === photoKey(p.url))))
    : galleryPhotos;
  list.forEach((p, i) => {
    const f = el('figure');
    const img = el('img');
    img.referrerPolicy = 'no-referrer';
    img.src = p.url;
    const x = el('button', '✕', 'remove');
    x.title = "Don't print this photo";
    x.onclick = () => { f.remove(); updateStatus(); };
    f.append(img, x, el('figcaption', 'Photo ' + (i + 1)));
    box.append(f);
  });
  updateStatus();
}

function updateStatus() {
  const n = $('photos').querySelectorAll('figure').length;
  $('status').textContent = n + (n === 1 ? ' photo' : ' photos') + ' ready to print';
}

function renderDetails(d) {
  $('title').textContent = d.title || '';
  $('price').textContent = d.price || '';
  $('source').textContent = d.url + '  —  printed ' + new Date().toLocaleDateString();
  const box = $('details');

  // Measurements first — that's usually what matters most.
  const dimWords = /dimension|width|height|depth|length|weight|size|diameter|seat|arm|clearance|overall|assembled|capacity/i;
  const dimSpecs = d.specs.filter(([k]) => dimWords.test(k));
  const otherSpecs = d.specs.filter(([k]) => !dimWords.test(k));

  const table = (rows) => {
    const t = el('table');
    rows.forEach(([k, v]) => { const tr = el('tr'); tr.append(el('td', k), el('td', v)); t.append(tr); });
    return t;
  };
  const list = (items) => { const ul = el('ul'); items.forEach((s) => ul.append(el('li', s))); return ul; };

  if (dimSpecs.length || d.lines.length) {
    box.append(el('h2', 'Measurements'));
    if (dimSpecs.length) box.append(table(dimSpecs));
    if (d.lines.length) box.append(list(d.lines));
  }
  if (d.bullets.length) { box.append(el('h2', 'About this item')); box.append(list(d.bullets)); }
  if (otherSpecs.length) { box.append(el('h2', 'Details')); box.append(table(otherSpecs)); }
  if (!d.bullets.length && d.description) { box.append(el('h2', 'Description')); box.append(el('p', d.description)); }

  const pt = $('pagetext');
  pt.append(el('h2', 'All page text'), el('pre', d.pageText || ''));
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
  // tidy up old jobs
  const old = Object.keys(all).filter((k) => k.startsWith('job-') && k !== job);
  if (old.length) chrome.storage.session.remove(old);
  if (!data) {
    $('sheet').innerHTML = '';
    $('sheet').append(el('p', 'Nothing to show. Go back to the product page and click the printer button again.', 'msg'));
    $('status').textContent = '';
    return;
  }
  document.title = 'Print: ' + (data.title || data.host);
  renderDetails(data);

  galleryPhotos = await pickPhotos(data.gallery);
  extraPhotos = await pickPhotos(data.others);
  // If we couldn't find a gallery, just use every real photo on the page.
  if (galleryPhotos.length < 2) { galleryPhotos = extraPhotos; extraPhotos = []; }
  if (!extraPhotos.length) $('showAll').parentElement.hidden = true;
  renderPhotos();

  // Open the print window automatically once, after the photos have drawn.
  if (!sessionStorage.getItem('printed-' + job)) {
    sessionStorage.setItem('printed-' + job, '1');
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    setTimeout(() => window.print(), 300);
  }
}

$('printBtn').onclick = () => window.print();
$('layout').onchange = (e) => { document.body.className = 'per-' + e.target.value; };
$('showAll').onchange = renderPhotos;
$('showText').onchange = (e) => { $('pagetext').hidden = !e.target.checked; };

main();
