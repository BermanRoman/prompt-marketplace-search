// Ozon extractor. Runs inside an open ozon.ru tab (built-in browser, signed in).
// Uses the site's own JSON API, so the agent gets compact data instead of pages.
// Install/upgrade ONLY via: python3 tools/install_snippet.py  (see tools/README.md).
// Never patch localStorage.ozx by hand: edit this file, bump VERSION, reinstall.
(() => {
  const VERSION = '2026-11-28.8';
  const API = '/api/entrypoint-api.bx/page/json/v2?url=';
  const S3 = 'https://ir.ozone.ru/s3/';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const cut = (s, n) => s && s.length > n ? s.slice(0, n) + '…' : s;
  const MED = /леч(ит|ени|ебн)|артрит|артроз|инсульт|туннельн|перелом|выводит сол|исцел/i;

  // First number in a string; understands '5 132 ₽', '4,9', '1.6 K', '12 тыс'. 0 stays 0.
  function num(s) {
    if (s == null) return null;
    if (typeof s === 'number') return Number.isFinite(s) ? s : null;
    const m = String(s).match(/\d[\d\s   ]*(?:[.,]\d+)?\s*(k|к|тыс|m|млн)?/i);
    if (!m) return null;
    let v = Number(m[0].replace(/[^\d.,]/g, '').replace(',', '.'));
    const suf = (m[1] || '').toLowerCase();
    if (suf === 'k' || suf === 'к' || suf === 'тыс') v *= 1e3; else if (suf === 'm' || suf === 'млн') v *= 1e6;
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  }

  async function page(url) {
    const r = await fetch(API + encodeURIComponent(url), { credentials: 'include' });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
    if (!/json/.test(r.headers.get('content-type') || '')) throw new Error('not JSON (antibot or signed out?) ' + url);
    await sleep(400 + Math.random() * 400); // be gentle
    return r.json();
  }
  const pick = (W, p) => { const k = Object.keys(W || {}).find(k => k.startsWith(p + '-')); return k ? JSON.parse(W[k]) : null; };

  // All human-readable strings under keys text/content/title (strings or arrays of strings), any depth.
  function texts(o, keys = /^(text|content|title)$/) {
    const out = [];
    const walk = (v, k) => {
      if (v == null) return;
      if (typeof v === 'string') {
        if (k && keys.test(k)) { const t = v.trim(); if (t) out.push(t); }
        else if (/^\s*[{[]/.test(v) && v.length > 20) { try { walk(JSON.parse(v)); } catch (e) { /* not JSON */ } }
      } else if (Array.isArray(v)) v.forEach(x => walk(x, k));
      else if (typeof v === 'object') for (const [kk, vv] of Object.entries(v)) walk(vv, kk);
    };
    walk(o);
    return out;
  }
  const imgPaths = o => [...new Set((JSON.stringify(o || '').match(/https:\/\/ir\.ozone\.ru\/s3\/[^"\\\s]+?\.(?:jpe?g|png|webp)/g) || [])
    .map(u => u.replace(S3, '').replace(/\/wc\d+\//, '/')))];

  function tile(it) {
    const o = { sku: String(it.sku || it.id) };
    try {
      o.link = it.action?.link?.split('?')[0];
      for (const m of it.mainState || []) {
        if (m.type === 'priceV2') {
          for (const p of m.priceV2?.price || []) { if (p.textStyle === 'PRICE') { o.price = num(p.text); o.cur = (p.text.match(/[₽$€₺]/) || [null])[0]; } if (p.textStyle === 'ORIGINAL_PRICE') o.oldPrice = num(p.text); }
        } else if (m.id === 'name') o.name = m.textDS?.text;
        else if (m.type === 'labelListV2') {
          const t = (m.labelListV2?.items || []).filter(x => x.type === 'text').map(x => x.text?.text || '');
          const rv = t.find(x => /отзыв/i.test(x)); const rt = t.find(x => /^\d[.,]\d$/.test(x.trim()));
          if (rv || rt) { if (rt) o.rating = num(rt); if (rv) o.reviews = num(rv); } else (o.labels = o.labels || []).push(t.join(' '));
        } else if (m.type === 'textDS' && m.textDS?.text) (o.labels = o.labels || []).push(m.textDS.text);
      }
      // Delivery: a title that looks like a date ('Завтра', '1 декабря', 'С 18 декабря'); never a button caption.
      const ts = texts(it.multiButton || {}, /^title$/);
      o.delivery = ts.find(t => /^(сегодня|завтра|послезавтра|с\s?\d|\d{1,2}\s[а-я]+)/i.test(t)) || null;
      o.far = !!(o.delivery && /^с\s?\d/i.test(o.delivery)); // 'С <date>' = long route, usually abroad
      const im = it.tileImage?.items?.find(x => x.image);
      o.img = im ? im.image.link.replace(S3, '') : null;
    } catch (e) { o.err = String(e); }
    return o;
  }

  // Search: Ozon returns 8 tiles per chunk; pages = chunks. extra = raw query suffix, e.g. '&sorting=rating'.
  async function search(text, pages = 10, extra = '') {
    let url = '/search/?text=' + encodeURIComponent(text) + '&from_global=true' + extra;
    const out = [], seen = new Set(), used = new Set();
    for (let i = 0; i < pages && url && !used.has(url); i++) {
      used.add(url);
      const j = await page(url), W = j.widgetStates || {};
      let fresh = 0;
      for (const k of Object.keys(W).filter(k => k.startsWith('tileGridDesktop')))
        for (const it of JSON.parse(W[k]).items || []) { const t = tile(it); if (!seen.has(t.sku)) { seen.add(t.sku); out.push(t); fresh++; } }
      if (!fresh) break;
      url = pick(W, 'infiniteVirtualPaginator')?.nextPage || j.nextPage;
    }
    return out;
  }

  // Several queries, deduped and filtered by name. Returns tiles; ozx.tilesTxt(tiles) feeds contact_sheet.py.
  async function searchMany(queries, { pages = 6, nameRe = null, exclude = null, minPrice = 0 } = {}) {
    const all = new Map();
    for (const q of queries) {
      const [text, n] = Array.isArray(q) ? q : [q, pages];
      for (const t of await search(text, n)) if (!all.has(t.sku)) { t.q = text; all.set(t.sku, t); }
    }
    return [...all.values()].filter(t => t.name && (!nameRe || nameRe.test(t.name)) && !(exclude && exclude.test(t.name)) && (t.price || 0) >= minPrice);
  }
  const tilesTxt = tiles => tiles.filter(t => t.img).map(t => [t.sku, t.price || 0, (t.delivery || '-').replace(/\s+/g, '_'), t.reviews || 0, t.far ? 1 : 0, t.img].join(' ')).join('\n');

  // Delivery point and currency: address from the header, currency from real prices of a search tile.
  async function where() {
    const j = await page('/');
    const t = (await search('носки', 1))[0] || {};
    return { address: texts(pick(j.widgetStates, 'addressBookBarWeb')).join(' | '), currency: t.cur || null };
  }

  // Product card: prices, seller, characteristics, variants, gallery and description images.
  async function product(sku, { variants = 15, desc = 0 } = {}) {
    const base = '/product/' + sku + '/';
    const p1 = await page(base), p2 = await page(base + '?layout_container=pdpPage2column&layout_page_index=2');
    const W = Object.assign({}, p1.widgetStates, p2.widgetStates);
    const price = pick(W, 'webPrice') || {}, score = pick(W, 'webReviewProductScore') || {};
    const chars = {};
    for (const grp of pick(W, 'webCharacteristics')?.characteristics || [])
      for (const sec of Object.values(grp)) if (Array.isArray(sec)) for (const c of sec) if (c?.name) chars[c.name] = (c.values || []).map(v => v.text).join(', ');
    const st = texts(pick(W, 'webCurrentSeller'));
    const si = st.indexOf('Магазин');
    const about = st.indexOf('О магазине');
    const legal = about >= 0 ? st.slice(about).filter(t => t !== 'О магазине') : [];
    const seller = {
      name: si >= 0 ? st.slice(si + 1).find(t => !/подписчик/.test(t)) || null : null,
      rating: num(st.find(t => /^\d[.,]\d$/.test(t))),
      orders: (() => { const i = st.indexOf('Заказы'); return i >= 0 ? st[i + 1] : null; })(),
      legal: legal[0] || null,
      location: legal.find(t => /^[A-Z]{2},/.test(t)) || null,
    };
    seller.abroad = !!(seller.location && !/^RU,/.test(seller.location)) || /co\.,?\s*ltd|limited|youxian/i.test(seller.legal || '');
    const asp = pick(W, 'webAspects');
    const aspects = (asp?.aspects || []).map(a => ({
      name: a.aspectName, total: num(a.aspectModalInfo?.realNumberOfVariants) || (a.variants || []).length,
      allSkus: (a.variants || []).map(v => String(v.sku)),
      variants: (a.variants || []).slice(0, variants).map(v => ({ sku: String(v.sku), text: v.data?.searchableText, price: num(texts(v).find(t => /₽/.test(t))), active: !!v.active })),
    }));
    const ds = Object.keys(W).filter(k => k.startsWith('webDescription-')).map(k => JSON.parse(W[k])); // page 1 and page 2 may both have one
    const descText = ds.map(d => texts(d.richAnnotationJson || d.richAnnotation || d).join(' ')).join(' ').trim();
    const descImages = [...new Set(ds.flatMap(imgPaths))];
    const title = pick(W, 'webProductHeading')?.title || '';
    return {
      sku: String(sku), url: 'https://www.ozon.ru' + base, title,
      cardPrice: num(price.cardPrice), price: num(price.price), originalPrice: num(price.originalPrice), available: price.isAvailable,
      rating: score.totalScore ?? null, reviews: score.reviewsCount ?? null,
      seller, chars, aspects,
      variantSkus: [...new Set(aspects.flatMap(a => a.allSkus))], // all variants, not only the shown ones: brand stores link whole lineups
      images: imgPaths(pick(W, 'webGallery')?.images), descImages, descLen: descText.length,
      description: desc ? cut(descText, desc) : undefined,
      medClaims: [...new Set(((title + ' ' + Object.values(chars).join(' ') + ' ' + descText).match(new RegExp(MED.source, 'gi')) || []).map(s => s.toLowerCase()))],
    };
  }

  // Reviews sample. Splits SKUs into: this SKU, variants of this card (colors/sizes), foreign products (merged card).
  async function reviews(sku, { pages = 2, sort = 'usefulness_desc', neg = 8, len = 300, variants = [], selfOnly = false } = {}) {
    const self = String(sku), vset = new Set(variants.map(String));
    let url = '/product/' + sku + '/reviews/?sort=' + sort, total = null, score = null;
    const products = {}, byId = new Map();
    for (let i = 0; i < pages && url; i++) {
      const s = pick((await page(url)).widgetStates, 'webListReviews');
      if (!s) break;
      total = s.paging?.total ?? total; score = s.productScore ?? score; Object.assign(products, s.products || {});
      for (const r of s.reviews || []) if (!byId.has(r.uuid)) byId.set(r.uuid, r);
      const nxt = (s.paging?.links || []).find(l => l.text === String(i + 2));
      if (!nxt) break;
      let q = nxt.urlParams || '';
      q = /sort=/.test(q) ? q.replace(/sort=[^&]*/, 'sort=' + sort) : q + (q.includes('?') ? '&' : '?') + 'sort=' + sort;
      url = '/product/' + sku + '/reviews/' + q;
    }
    const rs = [];
    for (const r of byId.values()) {
      try {
        const c = r.content || {}, id = String(r.itemId);
        rs.push({ sku: id, kind: id === self ? 'self' : vset.has(id) ? 'variant' : 'foreign', score: c.score ?? null,
          date: r.publishedAt ? new Date(r.publishedAt * 1000).toISOString().slice(0, 10) : null,
          media: (c.photos || []).length + (c.videos || []).length,
          text: cut([c.comment, c.positive && '+ ' + c.positive, c.negative && '− ' + c.negative].filter(Boolean).join(' '), len),
          variant: (products[id]?.variants || []).map(v => v.value).join(' / ') || null });
      } catch (e) { /* skip malformed review */ }
    }
    const n = rs.length || 1, share = k => +(rs.filter(r => r.kind === k).length / n).toFixed(2);
    const base = selfOnly ? rs.filter(r => r.kind === 'self') : rs; // selfOnly: stats only from reviews of this very SKU
    const dist = {}; for (const r of base) dist[r.score] = (dist[r.score] || 0) + 1;
    return { total, score, sampled: rs.length, self: share('self'), variant: share('variant'), foreign: share('foreign'),
      foreignExamples: [...new Set(rs.filter(r => r.kind === 'foreign').map(r => r.variant))].slice(0, 5),
      selfCount: rs.filter(r => r.kind === 'self').length,
      dist, withMedia: base.filter(r => r.media).length, negative: base.filter(r => r.score != null && r.score <= 3).slice(0, neg), recent: base.slice(0, 5) };
  }

  // Batch check in the background (javascript_tool cuts calls at 45 s): ozx.check([...]); then ozx.status(), ozx.table().
  function check(skus, { reviewPages = 2 } = {}) {
    const st = window._chk = { total: skus.length, done: 0, rows: {}, errors: {} };
    (async () => {
      for (const sku of skus) {
        try {
          const p = await product(sku);
          const r = await reviews(sku, { pages: reviewPages, variants: p.variantSkus, neg: 4, len: 160 });
          st.rows[sku] = { p, r };
        } catch (e) { st.errors[sku] = String(e); }
        st.done++;
      }
    })();
    return 'started ' + skus.length;
  }
  const status = () => ({ done: window._chk?.done, total: window._chk?.total, errors: window._chk?.errors });
  // One TSV line per SKU. Flags: MERGED (foreign reviews ≥ 0.3), FAKE_OLD (old price ≥ 3× price), MED (medical claims), ALL5 (no review below 5).
  function table() {
    const head = 'sku\ttitle\tcard\tprice\told\tseller\tabroad\trating\treviews\tself/var/foreign\tdist\tmedia\tg/d imgs\tflags';
    const rows = Object.entries(window._chk?.rows || {}).map(([sku, { p, r }]) => {
      const fl = [];
      if (r.foreign >= 0.3) fl.push('MERGED');
      if (p.originalPrice && p.price && p.originalPrice >= 3 * p.price) fl.push('FAKE_OLD');
      if (p.medClaims.length) fl.push('MED:' + p.medClaims.slice(0, 3).join(','));
      if (r.sampled >= 20 && Object.keys(r.dist).every(k => k === '5')) fl.push('ALL5');
      return [sku, cut(p.title, 50), p.cardPrice, p.price, p.originalPrice, p.seller.name, p.seller.abroad ? 1 : 0, p.rating, p.reviews,
        [r.self, r.variant, r.foreign].join('/'), JSON.stringify(r.dist), r.withMedia, p.images.length + '/' + p.descImages.length, fl.join(' ')].join('\t');
    });
    return [head, ...rows].join('\n');
  }
  // images.txt lines for fetch_images.py: 'sku d0=<path> ...'. only: 'd' (description), 'g' (gallery) or 'gd'.
  function imagesTxt(skus, { only = 'd', max = 12 } = {}) {
    return skus.map(sku => {
      const p = window._chk?.rows?.[sku]?.p; if (!p) return null;
      const parts = [];
      if (only.includes('g')) p.images.slice(0, max).forEach((u, i) => parts.push('g' + i + '=' + u));
      if (only.includes('d')) p.descImages.slice(0, max).forEach((u, i) => parts.push('d' + i + '=' + u));
      if (!parts.length) p.images.slice(0, max).forEach((u, i) => parts.push('g' + i + '=' + u)); // no description images: fall back to gallery
      return sku + ' ' + parts.join(' ');
    }).filter(Boolean).join('\n');
  }

  // Snapshot of cart and favorites (SKU lists). Take it before a search and at acceptance.
  async function state() {
    const c = pick((await page('/cart')).widgetStates, 'cartSplit');
    const cart = [...new Set((c?.cartItems || []).map(it => (JSON.stringify(it).match(/items[\\"]*:\[[\\"]*(\d{5,})/) || [])[1]).filter(Boolean))];
    const fav = new Set();
    let url = '/my/favorites', used = new Set(), total = null;
    for (let i = 0; i < 20 && url && !used.has(url) && (total == null || fav.size < total); i++) {
      used.add(url);
      const j = await page(url), W = j.widgetStates || {};
      if (total == null) { const t = texts(pick(W, 'tabs')); const i2 = t.indexOf('Избранное'); total = i2 >= 0 ? num(t[i2 + 1]) : null; }
      for (const k of Object.keys(W).filter(k => k.startsWith('tileGridDesktop'))) for (const it of JSON.parse(W[k]).items || []) fav.add(String(it.sku || it.id));
      url = pick(W, 'paginator')?.nextPage || j.nextPage;
    }
    return { cart, favorites: [...fav].slice(0, total ?? undefined), favTotal: total }; // later pages append recommendations: cut at the tab counter
  }

  window.ozx = { VERSION, num, page, pick, texts, where, search, searchMany, tilesTxt, product, reviews, check, status, table, imagesTxt, state };
  return 'ozx ' + VERSION;
})();
