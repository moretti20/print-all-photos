// Click the toolbar button -> read the current page -> open a print-ready tab.
// Wait until a tab has finished loading (or give up after a while).
function waitForLoad(tabId, ms = 20000) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); setTimeout(resolve, 1500); };
    const fn = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const t = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(fn);
  });
}

chrome.action.onClicked.addListener(async (tab) => {
  try {
    // If he picked another color/size, many shops change the address but keep the
    // first product's data in the page. Reload so the data matches what's picked.
    const [chk] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const n = performance.getEntriesByType('navigation')[0];
        if (n && n.name.split('#')[0] !== location.href.split('#')[0]) return { reload: true };
        // Wayfair switches colors without changing the address. The photos on screen carry
        // the chosen option's number (…-1973305548.jpg); open the page for that option.
        if (/(^|\.)(wayfair|jossandmain|allmodern|birchlane|perigold)\./.test(location.hostname)) {
          const u = new URL(location.href);
          const piid = u.searchParams.get('piid') || '';
          const counts = {};
          document.querySelectorAll('img').forEach((i) => {
            const src = decodeURIComponent(i.currentSrc || i.src || '');
            const r = i.getBoundingClientRect();
            if (!/wfcdn/.test(src) || r.width < 40 || r.top + scrollY > 1400) return;
            const m = src.match(/-(\d{6,})\.(jpe?g|png|webp)$/i);
            if (m) counts[m[1]] = (counts[m[1]] || 0) + 1;
          });
          const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
          if (top && piid && !piid.includes(',') && top[0] !== piid) {
            u.searchParams.set('piid', top[0]);
            return { go: u.href };
          }
        }
        return {};
      },
    });
    const fix = (chk && chk.result) || {};
    if (fix.reload || fix.go) {
      const loaded = waitForLoad(tab.id);
      if (fix.go) await chrome.tabs.update(tab.id, { url: fix.go });
      else await chrome.tabs.reload(tab.id);
      await loaded;
    }
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: collectPage,
    });
    const key = 'job-' + Date.now();
    await chrome.storage.session.set({ [key]: res.result });
    chrome.tabs.create({ url: chrome.runtime.getURL('print.html?job=' + key), index: tab.index + 1 });
  } catch (e) {
    chrome.tabs.create({
      url: chrome.runtime.getURL('print.html?error=' + encodeURIComponent(String(e && e.message || e))),
      index: tab.index + 1,
    });
  }
});

// Runs inside the product page. Must be fully self-contained.
async function collectPage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const host = location.hostname;
  const isAmazon = /(^|\.)amazon\./.test(host);
  const isWayfair = /(^|\.)(wayfair|jossandmain|allmodern|birchlane|perigold)\./.test(host);
  const isRugs = /(^|\.)rugs\.com$/.test(host);
  let rugsData = null;
  if (isRugs) {
    try { rugsData = JSON.parse((document.getElementById('shop-ssr-data') || {}).textContent || 'null'); } catch (e) { rugsData = null; }
  }

  // 1) Scroll through the page so lazy-loaded photos/details appear, then go back.
  const startY = scrollY;
  for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 40; y += innerHeight * 0.9, i++) {
    scrollTo(0, y);
    await sleep(100);
  }
  scrollTo(0, startY);
  await sleep(400);

  // ---------- helpers ----------
  const abs = (u) => {
    if (!u || typeof u !== 'string') return null;
    u = u.trim().replace(/\\\//g, '/');
    if (/^(data|blob):/i.test(u)) return null;
    try { u = new URL(u, location.href).href; } catch { return null; }
    return /^https?:/i.test(u) ? u : null;
  };
  const bestSrcset = (ss) => {
    if (!ss) return null;
    let best = null, bestN = -1;
    ss.split(/,\s+(?=\S)/).forEach((part) => {
      const [u, d] = part.trim().split(/\s+/);
      const n = d ? parseFloat(d) * (d.endsWith('x') ? 1000 : 1) : 1;
      if (n > bestN) { bestN = n; best = u; }
    });
    return best;
  };
  // Wayfair's image key (needed to build working big-photo links).
  let wfKey = '';
  if (isWayfair) {
    for (const sc of document.querySelectorAll('script:not([src])')) {
      const k = (sc.textContent || '').match(/(?:IMAGE_KEY|imageKey)\\*"\s*:\s*\\*"([^"\\]+)/);
      if (k) { wfKey = k[1]; break; }
    }
  }
  const wfHash = (str) => { let r = 0; for (let i = 0; i < str.length; i++) { r = (r << 5) - r + str.charCodeAt(i); r &= r; } return r; };
  const wfPhoto = (id) => {
    const cmd = 'resize-h1600-w1600^compr-r85';
    const code = Math.abs(wfHash(cmd + id + wfKey)).toString().slice(-8);
    return `https://assets.wfcdn.com/im/${code}/${encodeURIComponent(cmd)}/${String(id).slice(0, 4)}/${id}/default_name.jpg`;
  };

  // Upgrade known thumbnail URLs to full size.
  const upgrade = (u) => {
    if (!u) return u;
    // Amazon: .../images/I/71abc._AC_SX300_.jpg -> .../images/I/71abc.jpg (original size)
    if (/media-amazon\.com\/images\/I\//.test(u) || /images-amazon\.com\/images\/I\//.test(u)) {
      return u.replace(/\._[^/]*?_\.(jpe?g|png|webp|gif)/i, '.$1');
    }
    // Wayfair family: .../resize-h400-w400%5Ecompr-r85/... -> big
    // Wayfair family: build a proper 1600px link the same way Wayfair's own site does
    // (the number after /im/ is a code made from the size, photo ID and the site's image key).
    if (/wfcdn\.com/.test(u)) {
      const m = u.match(/\/(\d{3,5})\/(\d{5,})\/[^/]*$/);
      if (m && wfKey) return wfPhoto(m[2]);
      return u; // leave Wayfair's own link untouched
    }
    return u;
  };
  const imgsFrom = (root) => {
    const out = [];
    const push = (u) => { u = abs(u); if (u) out.push(upgrade(u)); };
    root.querySelectorAll('img').forEach((img) => {
      push(bestSrcset(img.getAttribute('srcset') || img.getAttribute('data-srcset')));
      push(img.currentSrc || img.src);
      ['data-src', 'data-lazy', 'data-lazy-src', 'data-original', 'data-zoom-image', 'data-old-hires',
       'data-large', 'data-full', 'data-hires', 'data-image', 'data-zoom-src'].forEach((a) => push(img.getAttribute(a)));
      const dyn = img.getAttribute('data-a-dynamic-image'); // Amazon
      if (dyn) { try { Object.keys(JSON.parse(dyn)).forEach(push); } catch {} }
    });
    root.querySelectorAll('source[srcset], source[data-srcset]').forEach((s) =>
      push(bestSrcset(s.getAttribute('srcset') || s.getAttribute('data-srcset'))));
    root.querySelectorAll('a[href]').forEach((a) => {
      if (/\.(jpe?g|png|webp|avif)(\?|$)/i.test(a.getAttribute('href'))) push(a.href);
    });
    root.querySelectorAll('[style*="background"]').forEach((el) => {
      const m = (el.getAttribute('style') || '').match(/url\(["']?([^"')]+)["']?\)/);
      if (m) push(m[1]);
    });
    return out;
  };
  const txt = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');

  // ---------- JSON-LD (structured product data) ----------
  const ld = [];
  document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
    try { const j = JSON.parse(s.textContent); (Array.isArray(j) ? j : [j]).forEach((x) => ld.push(x)); } catch {}
  });
  const flatLd = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    flatLd.push(o);
    if (o['@graph']) walk(o['@graph']);
  };
  ld.forEach(walk);
  const product = flatLd.find((o) => /Product/i.test([].concat(o['@type'] || []).join(' ')));
  const ldImages = [];
  if (product && product.image) {
    [].concat(product.image).forEach((i) => {
      const u = abs(typeof i === 'string' ? i : i && (i.contentUrl || i.url));
      if (u) ldImages.push(upgrade(u));
    });
  }

  // ---------- photos ----------
  let gallery = [];
  let others = [];

  if (isAmazon) {
    // Amazon keeps the full gallery in an inline script ("colorImages" -> hiRes/large).
    document.querySelectorAll('script:not([src])').forEach((s) => {
      const t = s.textContent;
      if (!t || t.indexOf('colorImages') === -1) return;
      const m = t.match(/['"]colorImages['"]\s*:\s*\{\s*['"]initial['"]\s*:\s*(\[[\s\S]*?\])\s*\}/);
      if (!m) return;
      const re = /"(?:hiRes|large|mainUrl)"\s*:\s*"(https?:[^"]+)"/g;
      let r;
      while ((r = re.exec(m[1]))) gallery.push(upgrade(abs(r[1])));
    });
    ['#imageBlock', '#altImages', '#main-image-container', '#imgTagWrapperId', '#ebooksImageBlock']
      .forEach((sel) => { const el = document.querySelector(sel); if (el) gallery.push(...imgsFrom(el)); });
    gallery = gallery.filter((u) => u && /\/images\/I\//.test(u)); // drop play-button icons etc.
    others = imgsFrom(document);
  } else {
    // Find the main photo near the top, then the container that holds its thumbnails.
    let main = null, mainArea = 0;
    document.querySelectorAll('img').forEach((img) => {
      const r = img.getBoundingClientRect();
      const top = r.top + scrollY;
      const area = r.width * r.height;
      if (top < innerHeight * 1.5 && area > mainArea && r.width > 150) { main = img; mainArea = area; }
    });
    if (main) {
      let el = main.parentElement, chosen = null;
      while (el && el !== document.body) {
        const h = el.getBoundingClientRect().height;
        if (h > innerHeight * 2.2) break;
        if (el.querySelectorAll('img, [style*="background"]').length >= 3) chosen = el;
        el = el.parentElement;
      }
      gallery = imgsFrom(chosen || main.parentElement);
    }
    gallery.push(...ldImages);
    others = imgsFrom(document);
  }

  // Wayfair: the full photo list lives in page data as "TrayImage" image IDs.
  // The first cluster is this product; later clusters are ads/other products.
  const wfDims = [];
  if (isWayfair) {
    const big = [...document.querySelectorAll('script:not([src])')].map((s) => s.textContent).join('\n');
    // Split Wayfair's photo-ID lists into groups, then keep the group that matches
    // this product (its photos on the page carry the product ID or name).
    const re = /imageId\\*"\s*:\s*(\d+)[^{}]{0,300}?TrayImage/g;
    let m, last = -1, cur = [];
    const clusters = [];
    while ((m = re.exec(big))) {
      if (last >= 0 && m.index - last > 4000) { clusters.push(cur); cur = []; }
      last = m.index;
      cur.push(m[1]);
    }
    if (cur.length) clusters.push(cur);
    const piid = (new URL(location.href).searchParams.get('piid') || '').split(',')[0];
    const h1 = (document.querySelector('h1') ? document.querySelector('h1').innerText : '').trim();
    const idOf = (src) => (src.match(/\/(\d{3,5})\/(\d{5,})\/[^/]*$/) || [])[2];
    const anchorImgs = [...document.querySelectorAll('img')].filter((i) => {
      const src = i.currentSrc || i.src || '';
      const alt = (i.alt || '').split(',')[0].trim();
      if (!/wfcdn/.test(src)) return false;
      if (piid && src.includes(piid)) return true;
      return alt.length > 5 && h1 && h1.startsWith(alt.slice(0, 25));
    });
    const anchors = new Set(anchorImgs.map((i) => idOf(i.currentSrc || i.src)).filter(Boolean));
    let ids = [], bestHits = 0;
    clusters.forEach((c) => {
      const hits = c.filter((x) => anchors.has(x)).length;
      if (hits > bestHits) { bestHits = hits; ids = [...new Set(c)]; }
    });
    if (!ids.length) ids = [...anchors]; // fall back to the product's own photos on the page
    // Measurement diagram first — that's the most useful page to print.
    const dimImgs = [...document.querySelectorAll('img')].filter((i) => /dimension/i.test(i.alt || ''))
      .map((i) => upgrade(abs(i.currentSrc || i.src)));
    const wfGallery = [...dimImgs, ...(wfKey ? ids.map(wfPhoto) : anchorImgs.map((i) => i.currentSrc || i.src))];
    gallery = wfGallery; // never mix in other products' photos

    const dRe = /\\*"key\\*"\s*:\s*\\*"([^"\\]+)\\*"\s*,\s*\\*"value\\*"\s*:\s*\\*"((?:[^"\\]|\\\\[^"])*?)\\*"\s*,\s*\\*"__typename\\*"\s*:\s*\\*"ListingVariantStructuredDimension/g;
    while ((m = dRe.exec(big)) && wfDims.length < 60) wfDims.push([m[1], m[2].replace(/\\+/g, '')]);
  }
  // Rugs.com: the full photo list (large size) is in the page's product data.
  if (isRugs && rugsData && Array.isArray(rugsData.image_viewer_images)) {
    const list = rugsData.image_viewer_images.map((x) => x && (x.large || x.desktop_gallery || x.mobile)).filter(Boolean);
    if (list.length) gallery = list;
  }
  ['og:image', 'twitter:image'].forEach((p) => {
    const m = document.querySelector(`meta[property="${p}"], meta[name="${p}"]`);
    if (m) others.push(upgrade(abs(m.content)));
  });

  // ---------- details ----------
  const title = txt(document.querySelector('#productTitle')) || txt(document.querySelector('h1')) ||
    (product && product.name) || document.title;

  let price = '';
  const amzPrice = document.querySelector('#corePrice_feature_div .a-offscreen, #corePriceDisplay_desktop_feature_div .a-offscreen, .a-price .a-offscreen');
  if (amzPrice) price = txt(amzPrice) || amzPrice.textContent.trim();
  if (!price && product && product.offers) {
    const o = [].concat(product.offers)[0] || {};
    const p = o.price || o.lowPrice;
    if (p) price = (o.priceCurrency === 'USD' || !o.priceCurrency ? '$' : o.priceCurrency + ' ') + p;
  }

  // Wayfair hides specs behind a "Specifications" button — open it so the details load.
  if (isWayfair) {
    const btns = [...document.querySelectorAll('button')].filter((b) =>
      /^specifications$/i.test((b.innerText || '').trim()) && b.getAttribute('aria-expanded') === 'false');
    if (btns.length) { btns[0].click(); await sleep(900); scrollTo(0, startY); }
  }

  // Name of the section a spec list sits under (e.g. "Product Dimensions", "Assembly").
  const HEAD = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
  const sectionTitle = (el) => {
    let n = el;
    for (let d = 0; d < 5 && n; d++) {
      let p = n.previousElementSibling, tries = 0;
      while (p && tries++ < 3) {
        const h = p.matches(HEAD) ? p : p.querySelector(HEAD);
        const t = h && txt(h);
        if (t && t.length < 60) return t;
        p = p.previousElementSibling;
      }
      n = n.parentElement;
    }
    return 'Details';
  };
  // Skip spec lists that belong to "similar items", ads, reviews, etc.
  const junk = (el) => !!el.closest('header, footer, nav, [aria-label*="ompare" i], [data-hb-id*="Carousel" i], [class*="carousel" i], [class*="Carousel"], [class*="review" i]');

  const groups = []; // [{title, rows:[[k,v]]}]
  const seenSpec = new Set();
  const addSpec = (group, k, v) => {
    k = (k || '').replace(/[‎‏:]/g, '').replace(/\s+/g, ' ').trim();
    v = (v || '').replace(/[‎‏]/g, '').replace(/\s+/g, ' ').trim();
    if (!k || !v || k.length > 80 || v.length > 400) return;
    const id = k.toLowerCase() + '|' + v.toLowerCase();
    if (seenSpec.has(id)) return;
    seenSpec.add(id);
    let g = groups.find((x) => x.title === group);
    if (!g) { g = { title: group, rows: [] }; groups.push(g); }
    if (g.rows.length < 60) g.rows.push([k, v]);
  };
  wfDims.forEach(([k, v]) => addSpec('Dimensions', k, v));
  if (isRugs && rugsData && Array.isArray(rugsData.structured_description)) {
    rugsData.structured_description.forEach((r) => { if (r && r.heading && r.content && !/^product identification$/i.test(r.heading)) addSpec('Product Details', r.heading, String(r.content).replace(/<[^>]+>/g, '')); });
  }
  document.querySelectorAll('table').forEach((tb) => {
    if (junk(tb)) return;
    const title = sectionTitle(tb);
    tb.querySelectorAll('tr').forEach((tr) => {
      const cells = tr.querySelectorAll('th, td');
      if (cells.length === 2) addSpec(title, cells[0].textContent, cells[1].textContent);
    });
  });
  document.querySelectorAll('dl').forEach((dl) => {
    if (junk(dl)) return;
    // Wayfair puts several small <dl>s under one heading; use the heading above each.
    const title = sectionTitle(dl);
    dl.querySelectorAll('dt').forEach((dt) => {
      const dd = dt.nextElementSibling;
      if (dd && dd.tagName === 'DD') addSpec(title, dt.textContent, dd.textContent);
    });
  });
  document.querySelectorAll('#detailBullets_feature_div li, #detailBulletsWrapper_feature_div li').forEach((li) => {
    const t = li.textContent.replace(/\s+/g, ' ').trim();
    const i = t.indexOf(':');
    if (i > 0) addSpec('Product information', t.slice(0, i), t.slice(i + 1));
  });

  // Price on Wayfair (not in structured data): first $ amount near the title.
  if (!price) {
    let n = document.querySelector('h1');
    for (let d = 0; d < 7 && n && !price; d++) {
      n = n.parentElement;
      const m = n && (n.innerText || '').match(/\$\s?\d[\d,]*(\.\d\d)?/);
      if (m) price = m[0].replace(/\s/g, '');
    }
  }

  if (isRugs) {
    const pe = document.querySelector('.price');
    if (pe && /\$\s?\d/.test(pe.innerText || '')) price = (pe.innerText.match(/\$\s?\d[\d,]*(\.\d\d)?/) || [''])[0];
  }
  // ---------- chosen color (shown at the top so he can check it) ----------
  let color = '';
  {
    // "Color: Tan" on one line, or "Color:" with the value on the next line (Wayfair).
    const lines = (document.body.innerText || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 500);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(?:[A-Za-z ]{0,20})?Colou?r\s*:\s*(.{0,40})$/);
      if (!m) continue;
      color = m[1].trim() || (lines[i + 1] && lines[i + 1].length <= 40 ? lines[i + 1] : '');
      if (color) break;
    }
    if (!color && isRugs && rugsData && Array.isArray(rugsData.structured_description)) {
      const c = rugsData.structured_description.find((r) => r && /^colors?$/i.test(r.heading || ''));
      const m = c && String(c.content).match(/primary color is ([^.]+)/i);
      if (m) color = m[1].trim();
    }
  }

  // ---------- stock ----------
  let stock = '';
  if (isRugs && rugsData && Array.isArray(rugsData.structured_description)) {
    const av = rugsData.structured_description.find((r) => r && /availability/i.test(r.heading || ''));
    if (av) stock = String(av.content).replace(/<[^>]+>/g, '').trim();
  }
  const amzAvail = document.querySelector('#availability');
  if (isAmazon && amzAvail) stock = txt(amzAvail);
  if (!stock && isWayfair) {
    const big2 = [...document.querySelectorAll('script:not([src])')].map((sc) => sc.textContent).join('\n');
    const sm = big2.match(/stockStatus\\*"\s*:\s*\\*"([A-Z_]+)/);
    if (sm) stock = sm[1].toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
    // "Only 3 left" etc. near the title
    let n = document.querySelector('h1');
    for (let d = 0; d < 7 && n; d++) n = n.parentElement;
    const few = n && (n.innerText || '').match(/only \d+ left[^\n]{0,20}/i);
    if (few) stock = few[0].trim();
  }
  if (!stock && product && product.offers) {
    const av = ([].concat(product.offers)[0] || {}).availability || '';
    const name = String(av).split('/').pop();
    if (name) stock = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
  }
  const inStock = /\bin ?stock\b|only \d+ left|^available/i.test(stock) && !/out of stock|unavailable|not available|backorder/i.test(stock);

  // Key feature bullets
  let bullets = [];
  document.querySelectorAll('#feature-bullets li, #featurebullets_feature_div li').forEach((li) => {
    const t = txt(li); if (t) bullets.push(t);
  });

  // Loose measurement lines — only when the page has no proper spec list,
  // because otherwise they pick up sizes of other products on the page.
  const dimKey = /dimension|width|height|depth|length|weight|diameter|seat|clearance|size/i;
  const haveDims = groups.some((g) => g.rows.some(([k]) => dimKey.test(k)));
  const dimRe = /(\b\d+(\.\d+)?\s*("|”|''|in\b|inch|inches|ft\b|feet|foot|cm\b|mm\b|lb|lbs|pounds)|\b\d+(\.\d+)?\s*[x×]\s*\d+|\b(dimensions?|overall|width|height|depth|length|diameter|weight capacity|seat height|seat depth|arm height|assembled|clearance)\b)/i;
  const lines = [];
  if (!haveDims) {
    const seenLine = new Set();
    const mainArea = document.querySelector('main, [role="main"], #dp, #ppd') || document.body;
    mainArea.querySelectorAll('li, p, span, div, td, dd').forEach((el) => {
      if (lines.length >= 30 || junk(el)) return;
      if (el.closest('script, style, noscript')) return;
      if (el.children.length > 3) return;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length < 4 || t.length > 220 || !dimRe.test(t)) return;
      const key = t.toLowerCase();
      for (const s of seenLine) if (s.includes(key) || key.includes(s)) return;
      seenLine.add(key);
      lines.push(t);
    });
  }

  const description = (product && typeof product.description === 'string' ? product.description : '') ||
    (document.querySelector('meta[name="description"]') || {}).content || '';

  return {
    url: location.href,
    host,
    title,
    price,
    stock,
    inStock,
    color,
    description: description.slice(0, 2000),
    bullets: bullets.slice(0, 20),
    groups,
    lines,
    strict: isWayfair || isAmazon || (isRugs && gallery.length > 0),
    gallery: [...new Set(gallery.filter(Boolean))].slice(0, 120),
    others: [...new Set(others.filter(Boolean))].slice(0, 300),
    pageText: (document.body.innerText || '').slice(0, 30000),
  };
}
