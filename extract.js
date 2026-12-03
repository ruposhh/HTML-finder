// extract.js: pulls only the "details" of a profile page (age, birth place, size, hair, studios ...)
// pageExtractor() runs INSIDE the browser page (it must stay self-contained).
// normalizeDetails() runs in Node and turns the raw labels into clean fields.

export function pageExtractor() {
  const clean = (s) => String(s || '').replace(/[ ​]/g, ' ').replace(/[ \t\r]+/g, ' ').trim();
  const out = { title: document.title || '', h1: '', image: '', pairs: [], studios: [], bio: '', lineCount: 0 };
  const body = document.body;
  if (!body) return out;
  const h1 = document.querySelector('h1');
  out.h1 = clean(h1 ? h1.innerText || h1.textContent : '');
  const og = document.querySelector('meta[property="og:image"],meta[name="og:image"]');
  out.image = og ? og.getAttribute('content') || '' : '';
  const isJavDb = /(^|\.)javdatabase\.com$/i.test(location.hostname || '');
  if (!out.image && isJavDb) {
    const portImg = document.querySelector('.idol-portrait img');
    if (portImg) out.image = portImg.getAttribute('src') || '';
  }
  if (isJavDb) {
    // ---- javdatabase profile: read the labelled block ("<b>Age:</b> 26 - <b>DOB:</b> ...") piece by piece ----
    const h1el = document.querySelector('h1.idol-name') || document.querySelector('.entry-content h1');
    const box = h1el && h1el.parentElement;
    const SOC = [
      [/(^|\.)(x|twitter)\.com$/, 'twitter'], [/(^|\.)instagram\.com$/, 'instagram'], [/(^|\.)(facebook|fb)\.com$/, 'facebook'],
      [/(^|\.)tiktok\.com$/, 'tiktok'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'], [/(^|\.)onlyfans\.com$/, 'onlyfans'],
      [/(^|\.)fansly\.com$/, 'fansly'], [/(^|\.)snapchat\.com$/, 'snapchat'], [/(^|\.)(t\.me|telegram\.me)$/, 'telegram'],
      [/(^|\.)threads\.(net|com)$/, 'threads'], [/(^|\.)line\.me$/, 'line'], [/(^|\.)(ameblo\.jp|livedoor\.(jp|blog)|note\.com|fc2\.com|hatenablog\.com)$/, 'blog'],
      [/(^|\.)(lit\.link|linktr\.ee|linktree\.com|bio\.link|potofu\.me)$/, 'linktree'], [/(^|\.)twitcasting\.tv$/, 'twitcasting'],
      [/(^|\.)showroom-live\.com$/, 'showroom'], [/(^|\.)(dmm\.co\.jp|dmm\.com)$/, 'fanza'], [/(^|\.)wikipedia\.org$/, 'wikipedia'],
      [/(^|\.)imdb\.com$/, 'imdb'], [/(^|\.)pixiv\.net$/, 'pixiv'], [/(^|\.)reddit\.com$/, 'reddit'],
    ];
    const KEY = {
      'age': 'age', 'dob': 'born', 'date of birth': 'born', 'born': 'born', 'debut': 'debut', 'debut age': 'debutAge', 'birthplace': 'birthplace',
      'sign': 'starSign', 'blood': 'blood', 'measurements': 'measurements', 'cup': 'cup', 'height': 'height', 'weight': 'weight', 'shoe size': 'shoeSize',
      'hair length(s)': 'hairLength', 'hair length': 'hairLength', 'hair color(s)': 'hairColor', 'hair colour(s)': 'hairColor', 'hair color': 'hairColor',
      'tags': 'tags', 'jp': 'jpName', 'aliases': 'aliases', 'alias': 'aliases', 'also known as': 'aliases', 'aka': 'aliases', 'alt names': 'aliases',
    };
    const jp = [];
    if (box) {
      let cur = null;
      const push = () => { if (cur) { cur.v = cur.v.replace(/\s+/g, ' ').replace(/^[\s:–-]+|[\s–-]+$/g, '').trim(); if (cur.l) jp.push(cur); } cur = null; };
      for (const n of box.childNodes) {
        if (n.nodeType === 1 && n.tagName === 'B') { push(); cur = { l: clean(n.textContent).replace(/:$/, '').trim().toLowerCase(), v: '', tags: [] }; continue; }
        if (!cur) continue;
        if (n.nodeType === 1 && n.tagName === 'P') {
          // the paragraph that holds Tags / JP / social icons
          for (const m of n.childNodes) {
            if (m.nodeType === 1 && m.tagName === 'B') { push(); cur = { l: clean(m.textContent).replace(/:$/, '').trim().toLowerCase(), v: '', tags: [] }; continue; }
            if (!cur) continue;
            if (m.nodeType === 1 && m.tagName === 'A') {
              if (m.classList.contains('btn')) continue;
              if (m.classList.contains('idol-box-link')) { cur.tags.push(clean(m.textContent)); cur.v += ' ' + clean(m.textContent); }
              continue;
            }
            if (m.nodeType === 3 || (m.nodeType === 1 && m.tagName !== 'BR' && m.tagName !== 'A' && m.tagName !== 'I')) cur.v += ' ' + (m.textContent || '');
          }
          push();
          continue;
        }
        if (n.nodeType === 1 && n.tagName === 'BR') continue;
        if (n.nodeType === 1 && n.tagName === 'A' && n.classList.contains('btn')) continue;
        cur.v += ' ' + (n.textContent || '');
      }
      push();
    }
    if (jp.length >= 3) {
      out.jdb = true;
      for (const e of jp) {
        const k = KEY[e.l];
        if (!k) { if (e.v && e.v.length <= 80) out.pairs.push({ k: 'x', label: e.l, value: e.v }); continue; }
        if (k === 'tags') { if (e.tags.length) out.pairs.push({ k, label: 'Tags', value: e.tags.join(' - ') }); continue; }
        if (e.v) out.pairs.push({ k, label: e.l, value: e.v });
      }
      // links: social media / official pages (never the site's own links, sponsor buttons or "Request/Suggest" buttons)
      const social = {};
      for (const a of (box || document).querySelectorAll('a[href]')) {
        if (a.classList.contains('btn') || a.classList.contains('idol-box-link') || /sponsored/i.test(a.getAttribute('rel') || '') || a.hasAttribute('data-source')) continue;
        let su; try { su = new URL(a.href); } catch { continue; }
        const sh = su.hostname.toLowerCase().replace(/^www\./, '');
        if (!/^https?:$/.test(su.protocol) || /(^|\.)javdatabase\.com$/.test(sh) || /javhd|cospuri|clear-tv|virtualrealjapan|fellatiojapan/.test(sh)) continue;
        const sp = su.pathname.replace(/\/+$/, '');
        const hit = SOC.find(([re]) => re.test(sh));
        const plat = hit ? hit[1] : 'website';
        if (plat !== 'website' && (!sp || sp === '/')) continue;
        if (plat === 'twitter' && /^\/(javdatabase|intent|share|home|search|i)(\/|$)/i.test(sp)) continue;
        if (plat === 'instagram' && /^\/(p|reel|explore|accounts)(\/|$)/i.test(sp)) continue;
        if (plat === 'facebook' && /^\/(sharer|share|dialog|plugins)/i.test(sp)) continue;
        if (!social[plat] && Object.keys(social).length < 12) social[plat] = su.origin + su.pathname.replace(/\/+$/, '') + (plat === 'youtube' ? su.search : '');
      }
      if (Object.keys(social).length) out.social = social;
      // popularity: rating, votes, favourites, number of movies
      const rt = /\(\s*([\d.]+)\s*\/\s*5\s+from\s+(\d+)\s+votes?\)/i.exec(body.innerText || '');
      if (rt) { out.rating = +rt[1]; out.ratingVotes = +rt[2]; }
      const fav = document.querySelector('.simplefavorite-button-count,[data-favoritecount]');
      if (fav) { const n = parseInt((fav.getAttribute && fav.getAttribute('data-favoritecount')) || fav.textContent, 10); if (n >= 0) out.favorites = n; }
      let mc = 0;
      for (const h of document.querySelectorAll('h2,h3,h4')) { const m = /JAV Movies\s*\((\d[\d,]*)\)/i.exec(h.textContent || ''); if (m) mc += parseInt(m[1].replace(/,/g, ''), 10); }
      if (mc) out.movieCount = mc;
      out.lineCount = 99;
      return out;
    }
  }
  const jsonRaw = [];
  for (const sc of document.querySelectorAll('script')) {
    const t = sc.textContent || '';
    if (t.length < 200 || t.length > 3000000 || !/"label"\s*:/.test(t)) continue;
    const dec = (x) => { try { return JSON.parse('"' + x + '"'); } catch { return x; } };
    const re1 = /\{\s*"value"\s*:\s*"((?:[^"\\]|\\.){1,200})"\s*,\s*"label"\s*:\s*"((?:[^"\\]|\\.){2,30})"/g;
    const re2 = /\{\s*"label"\s*:\s*"((?:[^"\\]|\\.){2,30})"\s*,\s*"value"\s*:\s*"((?:[^"\\]|\\.){1,200})"/g;
    let m;
    while ((m = re1.exec(t)) && jsonRaw.length < 80) jsonRaw.push([dec(m[2]), dec(m[1])]);
    while ((m = re2.exec(t)) && jsonRaw.length < 80) jsonRaw.push([dec(m[1]), dec(m[2])]);
  }
  body.querySelectorAll('script,style,noscript,svg,template,iframe,select,option').forEach((n) => n.remove());
  const text = body.innerText || body.textContent || '';
  const lines = text.split(/\n+/).map(clean).filter(Boolean).slice(0, 2500);
  out.lineCount = lines.length;

  // [key, labels, looseOk]  looseOk = the label may appear without a colon
  const L = [
    ['iam', 'I am', 0],
    ['aliases', 'Aliases|Alias|Pseudonyms|Pseudonym|Also known as|Aka|Other names|Nicknames', 0],
    ['born', 'Born|Birthday|Birth ?date|Date of birth|DOB', 1],
    ['age', 'Age', 0],
    ['debut', 'Debut', 0],
    ['debutAge', 'Debut Age', 0],
    ['birthplace', 'Birthplace|Birth place|Place of birth|Hometown', 1],
    ['from', 'From|Home', 0],
    ['country', 'Country of origin|Country of birth|Country|Nationality', 0],
    ['state', 'State', 0],
    ['ethnicity', 'Ethnicity|Ethnic origin', 0],
    ['gender', 'Gender', 0],
    ['orientation', 'Orientation|Sexual orientation|Interested in', 0],
    ['bodyType', 'Body type|Build', 0],
    ['hairColor', 'Hair colou?r\\(s\\)|Hair colou?rs?|Hair', 0],
    ['hairLength', 'Hair length\\(s\\)|Hair lengths?', 0],
    ['eyes', 'Eye colou?r|Eyes', 0],
    ['height', 'Height', 0],
    ['weight', 'Weight', 0],
    ['shoeSize', 'Shoe Size', 0],
    ['blood', 'Blood(?: Type)?', 0],
    ['bust', 'Bust|Bra size|Bra/cup size|Cup size', 0],
    ['measurements', 'Measurements|Breast size|Bust-waist-hip|Bust/waist/hips|Vital statistics', 0],
    ['breastCm', 'Breast', 0],
    ['waistCm', 'Waist', 0],
    ['hipsCm', 'Hips?', 0],
    ['fakeBoobs', 'Fake boobs|Fake tits\\??|Implants', 1],
    ['boobs', 'Boobs|Breast type|Breasts', 0],
    ['butt', 'Butt', 0],
    ['tattoos', 'Tattoos?', 0],
    ['piercings', 'Piercings?', 0],
    ['careerStatus', 'Career status|Career', 0],
    ['careerPeriod', 'Career start and end|Career start/end|Years active|Active years|Career period', 0],
    ['starSign', 'Star sign|Zodiac|Zodiac sign|Sign', 0],
    ['tags', 'Tags', 0],
    ['jpName', 'JP|Japanese Name', 0],
    ['bio', 'About me|Biography|Bio|About', 0],
  ];
  const defs = L.map(([k, src, loose]) => ({
    k,
    colon: new RegExp('(?:^|[\\s,;|(])(?:' + src + ')\\s*:\\s*', 'gi'),
    loose: loose ? new RegExp('(?:^|[\\s,;|(])(?:' + src + ')\\s+(?=\\S)', 'gi') : null,
    whole: new RegExp('^(?:' + src + ')\\s*:?$', 'i'),
  }));

  const matchesIn = (line) => {
    const ms = [];
    for (const d of defs) {
      for (const re of [d.colon, d.loose]) {
        if (!re) continue;
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line))) {
          ms.push({ k: d.k, start: m.index, end: m.index + m[0].length, label: m[0].replace(/[\s,;|(:]+$/g, '').replace(/^[\s,;|(]+/, '') });
          if (m[0].length === 0) re.lastIndex++;
        }
      }
    }
    ms.sort((a, b) => a.start - b.start || b.end - a.end);
    const keep = [];
    for (const m of ms) {
      const inside = keep.some((p) => m.start >= p.start && m.start < p.end);
      if (!inside) keep.push(m);
    }
    return keep;
  };
  const NO_WHOLE = new Set(['from', 'state', 'country', 'iam', 'orientation', 'languages']);
  const wholeKey = (line, any) => {
    for (const d of defs) if (d.whole.test(line) && (any || !NO_WHOLE.has(d.k))) return d.k;
    return '';
  };

  const found = [];
  for (const [lab, val] of jsonRaw) {
    const k = wholeKey(String(lab).trim(), true);
    if (k) found.push({ k, label: String(lab).trim(), value: String(val).trim().slice(0, k === 'bio' ? 800 : 200), j: 1 });
  }
  let firstIdx = -1, lastIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ms = matchesIn(line);
    const wk = ms.length ? '' : wholeKey(line);
    if (wk) {
      const nxt = lines[i + 1] || '';
      if (nxt && !matchesIn(nxt).some((m) => m.start === 0) && !wholeKey(nxt)) {
        found.push({ k: wk, label: line.replace(/:$/, ''), value: nxt, li: i });
        if (firstIdx < 0) firstIdx = i;
        lastIdx = i + 1;
      }
      continue;
    }
    for (let j = 0; j < ms.length; j++) {
      const m = ms[j];
      const stop = j + 1 < ms.length ? ms[j + 1].start : line.length;
      let value = line.slice(m.end, stop).trim();
      if (!value && j === ms.length - 1) {
        const nxt = lines[i + 1] || '';
        if (nxt && !matchesIn(nxt).some((x) => x.start === 0) && !wholeKey(nxt)) value = nxt;
      }
      value = value.replace(/^[\s:,;|-]+|[\s,;|]+$/g, '');
      if (!value) continue;
      found.push({ k: m.k, label: m.label, value: value.slice(0, m.k === 'bio' ? 800 : 200), li: i });
      if (firstIdx < 0) firstIdx = i;
      lastIdx = i;
    }
  }
  // a real details block has several labels close together; lone hits (menus, footers) are dropped
  const loneOk = (p) => ['age', 'born', 'height', 'weight', 'measurements', 'bust', 'breastCm', 'waistCm', 'hipsCm'].includes(p.k) && p.value.length <= 40 && /\d/.test(p.value) && !/\+/.test(p.value) && (p.k !== 'age' || /^\d{2}(\s*(years?( old)?|y\.?o\.?))?$/i.test(p.value));
  out.pairs = found.filter((p) => p.j || found.some((q) => q !== p && (q.j || Math.abs(q.li - p.li) <= 10)) || loneOk(p));
  // jav.guru style: height and cup shown as separate small tags ("163 cm", "G-Cup") without a label
  if (!out.pairs.some((p) => p.k === 'height')) {
    const hl = lines.slice(0, 400).find((l) => /^(1[2-9]\d|20\d)\s*cm$/i.test(l));
    if (hl) out.pairs.push({ k: 'height', label: 'Height', value: hl, li: 0 });
  }
  if (!out.pairs.some((p) => p.k === 'bust')) {
    const cl = lines.slice(0, 400).map((l) => /^([A-K])[ -]?Cup$/i.exec(l)).find(Boolean);
    if (cl) out.pairs.push({ k: 'cup', label: 'Cup', value: cl[1].toUpperCase(), li: 0 });
  }
  // jav.guru style: a small tag such as "67 Unique Videos"
  if (!out.pairs.some((p) => p.k === 'uniqueVideos')) {
    for (const l of lines.slice(0, 400)) {
      const m = /^(\d[\d,.]*)\s+unique videos?$/i.exec(l) || /^unique videos?\s*:?\s*(\d[\d,.]*)$/i.exec(l);
      if (m) { out.pairs.push({ k: 'uniqueVideos', label: 'Unique Videos', value: m[1], li: 0 }); break; }
    }
  }

  // studios / paysites: a heading such as "Filmed For 4 Paysites:" or "Featured in:" followed by links
  const headRe = /^\s*(Filmed for \d+ (?:pay)?sites?|Featured in|Paysites|Studios|Networks?)\s*:?\s*$/i;
  for (const el of body.querySelectorAll('b,strong,h2,h3,h4,span,div,p,dt,label')) {
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim();
    const txt = own || (el.children.length === 0 ? (el.textContent || '').trim() : '');
    if (!headRe.test(txt)) continue;
    if (!/:\s*$/.test(txt) && !/^Filmed for/i.test(txt)) continue;
    const scope = el.querySelector('a') ? el : el.parentElement;
    if (!scope) continue;
    const names = [];
    for (const a of scope.querySelectorAll('a')) {
      const p = a.querySelector('.ps-name,[class*="name"]');
      const t = clean(p ? p.textContent : a.textContent) || clean((a.querySelector('img') || {}).alt);
      if (t && t.length >= 2 && t.length <= 40 && !/^(show|more|view|see)\b/i.test(t) && !names.includes(t)) names.push(t);
    }
    if (names.length) { out.studios = names.slice(0, 25); break; }
  }

  // other "Label: value" lines inside the details block (kept so nothing is lost)
  if (firstIdx >= 0) {
    const known = new Set(found.map((f) => f.label.toLowerCase()));
    const rawExtra = [];
    for (let i = Math.max(0, firstIdx - 2); i <= Math.min(lines.length - 1, lastIdx + 2); i++) {
      const m = /^([A-Z][A-Za-z ./&'-]{2,30}):\s*(\S.{0,160})$/.exec(lines[i]);
      if (m && !known.has(m[1].toLowerCase()) && !/https?:/i.test(m[2])) rawExtra.push({ k: 'x', label: m[1], value: m[2] });
    }
    out.pairs = out.pairs.concat(rawExtra.slice(0, 12));
  }
  return out;
}

// ---------------- Node side: clean up ----------------
const COUNTRY_FIX = [
  [/^(usa|u\.s\.a\.?|us|united states( of america)?|america)$/i, 'United States'],
  [/^(uk|u\.k\.|great britain|britain|england|scotland|wales)$/i, 'United Kingdom'],
  [/^(czechia|czech republic)$/i, 'Czech Republic'],
  [/^(russian federation)$/i, 'Russia'],
];
const countryName = (s) => {
  s = String(s || '').replace(/\(.*?\)/g, '').trim();
  for (const [re, to] of COUNTRY_FIX) if (re.test(s)) return to;
  return s;
};

function parseDate(s) {
  s = String(s || '');
  let m;
  if ((m = /(\d{4})-(\d{2})-(\d{2})/.exec(s))) return m[1] + '-' + m[2] + '-' + m[3];
  if ((m = /\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b/.exec(s))) return m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  m = /([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})/.exec(s);
  if (m) {
    const mo = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].slice(0, 3).toLowerCase());
    if (mo >= 0) return m[3] + '-' + String(mo + 1).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0');
  }
  return null;
}
const parseAge = (s) => {
  const m = /(\d{2})\s*(?:y\.?\s?o\.?|years?)/i.exec(String(s || '')) || /^\s*(\d{2})\s*$/.exec(String(s || ''));
  const a = m ? +m[1] : 0;
  return a >= 18 && a <= 90 ? a : null;
};
function parseHeight(s) {
  s = String(s || '');
  let m = /(\d{2,3})(?:\.\d+)?\s*cm/i.exec(s);
  if (m && +m[1] >= 120 && +m[1] <= 230) return +m[1];
  m = /(\d)\s*(?:ft|feet|')\s*(\d{1,2})?/i.exec(s);
  if (m) return Math.round((+m[1] * 12 + +(m[2] || 0)) * 2.54);
  m = /^\s*(\d{3})\b/.exec(s);
  if (m && +m[1] >= 120 && +m[1] <= 230) return +m[1];
  return null;
}
function parseWeight(s) {
  s = String(s || '');
  let m = /(\d{2,3})(?:\.\d+)?\s*kg/i.exec(s);
  if (m && +m[1] >= 30 && +m[1] <= 160) return +m[1];
  m = /(\d{2,3})\s*(?:lbs?|pounds)/i.exec(s);
  if (m) return Math.round(+m[1] * 0.4536);
  m = /^\s*(\d{2,3})\b/.exec(s);
  if (m && +m[1] >= 35 && +m[1] <= 140) return +m[1];
  return null;
}
function parseMeasure(s) {
  s = String(s || '');
  const re = /(\d{2,3})\s*([A-K]{1,3}(?:\+)?)?\s*[-–/]\s*(\d{2,3})\s*[-–/]\s*(\d{2,3})/g;
  const all = [];
  let m;
  while ((m = re.exec(s))) all.push({ bust: +m[1], cup: m[2] || '', waist: +m[3], hips: +m[4] });
  if (!all.length) return null;
  const a = all[0];
  if (a.bust > 60 && a.bust <= 160 && a.waist >= 40 && a.waist <= 130 && a.hips >= 55 && a.hips <= 160) {
    const o = { raw: s.slice(0, 60), bustCm: a.bust, waistCm: a.waist, hipsCm: a.hips };
    if (a.cup) o.cup = a.cup;
    o.bustIn = Math.round(a.bust / 2.54);
    o.waistIn = Math.round(a.waist / 2.54);
    o.hipsIn = Math.round(a.hips / 2.54);
    return o;
  }
  const o = { raw: s.slice(0, 60), bustIn: a.bust, waistIn: a.waist, hipsIn: a.hips };
  if (a.cup) o.cup = a.cup;
  const okIn = a.bust >= 26 && a.bust <= 60 && a.waist >= 18 && a.waist <= 50 && a.hips >= 28 && a.hips <= 60;
  if (!okIn) o.suspect = true;
  const b = all[1];
  if (b && b.bust > 60) { o.bustCm = b.bust; o.waistCm = b.waist; o.hipsCm = b.hips; }
  else if (okIn) { o.bustCm = Math.round(a.bust * 2.54); o.waistCm = Math.round(a.waist * 2.54); o.hipsCm = Math.round(a.hips * 2.54); }
  return o;
}
const yesNo = (s) => (/^(yes|true)/i.test(s) ? true : /^(no|none|false)/i.test(s) ? false : null);

export function isBlockedTitle(t) {
  return /just a moment|attention required|access denied|verify you are human|are you a robot|ddos|cloudflare/i.test(String(t || ''));
}

export function normalizeDetails(raw, url) {
  const isUnknown = (v) => /^\?+$|^unknown$|^n\/?a$|^none$|^-+$/i.test(String(v || '').trim());
  const first = {};
  const rawAll = {};
  for (const p of raw.pairs || []) {
    const val = String(p.value || '').trim();
    if (!val || isUnknown(val)) continue;
    if (!(p.k in first) && p.k !== 'x') first[p.k] = val;
    const lk = p.label.toLowerCase();
    if (!(lk in rawAll)) rawAll[lk] = val.slice(0, 120);
  }
  const d = {};
  let name = String(raw.h1 || '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 60) name = String(raw.title || '').split(/\s+[|–-]\s+/)[0];
  name = name.replace(/\s*-\s*JAV Profile$/i, '').replace(/\s*(Free Sex Videos.*|Porn Videos.*|Porn Pics.*|Nude.*|Biography.*|Brazzers Profile.*|'s Porn Videos.*|Pornstar page.*)$/i, '').replace(/\bVerified\b/i, '').trim();
  if (name) d.name = name.slice(0, 60);

  if (first.aliases) d.aliases = first.aliases.split(/\s*[,;/]\s*/).map((x) => x.trim()).filter((x) => x && x.length < 40 && x.toLowerCase() !== name.toLowerCase()).slice(0, 8);
  if (first.jpName && !isUnknown(first.jpName)) d.jpName = first.jpName.slice(0, 60);

  let iam = first.iam || '';
  if (iam) {
    const a = parseAge(iam); if (a) d.age = a;
    if (/female/i.test(iam)) d.gender = 'female'; else if (/\bmale\b/i.test(iam)) d.gender = 'male';
    const o = /(bisexual|straight|gay|lesbian)/i.exec(iam); if (o) d.orientation = o[1].toLowerCase();
  }
  if (first.gender && !d.gender) d.gender = /female/i.test(first.gender) ? 'female' : /male/i.test(first.gender) ? 'male' : first.gender.toLowerCase().slice(0, 20);
  if (first.orientation && !d.orientation) d.orientation = first.orientation.slice(0, 30);
  if (first.born) {
    const bd = parseDate(first.born);
    if (bd) d.birthDate = bd;
    else {
      const ym = /^(\d{4})-[\d?]{2}-[\d?]{2}$/.exec(first.born.trim());
      if (ym && +ym[1] >= 1940 && +ym[1] <= new Date().getFullYear() - 18) d.birthYear = +ym[1];
    }
    const a = parseAge(first.born); if (a && !d.age) d.age = a;
  }
  if (first.age && !d.age) { const a = parseAge(first.age); if (a) d.age = a; }
  if (first.debut) {
    const dd = parseDate(first.debut);
    const today = new Date().toISOString().slice(0, 10);
    if (dd && dd <= today) d.debut = dd;
  }
  if (first.debutAge) { const da = parseAge(first.debutAge); if (da) d.debutAge = da; }

  let place = first.birthplace || first.from || '';
  if (place.length > 60 || /:/.test(place) || isUnknown(place)) place = '';
  if (first.country && (first.country.length > 40 || /:/.test(first.country))) first.country = '';
  if (place) d.birthplace = place.replace(/\s*,\s*Unknown.*$/i, '').slice(0, 100);
  let country = first.country ? countryName(first.country) : '';
  if (/^(american|british|english|czech|russian|german|french|italian|spanish|hungarian|ukrainian|polish|canadian|australian|brazilian|colombian|japanese|korean|chinese|indian)$/i.test(country)) { d.nationality = first.country; country = ''; }
  else if (first.country && /^(none|unknown)$/i.test(first.country)) country = '';
  const isJavDbUrl = /javdatabase\.com/i.test(String(url || ''));
  if (!country && place) {
    if (isJavDbUrl) {
      const parts = place.split(',').map((x) => x.trim()).filter(Boolean);
      country = parts.length > 1 ? countryName(parts[parts.length - 1] || '') : 'Japan';
      if (/^unknown$/i.test(country)) country = '';
    } else {
      const parts = place.split(',').map((x) => x.trim()).filter(Boolean);
      const last = countryName(parts[parts.length - 1] || '');
      if (last && !/^unknown$/i.test(last)) country = last;
    }
  }
  if (country) d.country = country.slice(0, 40);
  if (first.state) d.state = first.state.slice(0, 40);
  if (first.ethnicity) d.ethnicity = first.ethnicity.slice(0, 30);
  if (first.bodyType) d.bodyType = first.bodyType.slice(0, 30);
  if (first.hairColor) d.hairColor = first.hairColor.replace(/\s+,/g, ',').slice(0, 40);
  if (first.hairLength) d.hairLength = first.hairLength.slice(0, 30);
  if (first.eyes) d.eyes = first.eyes.slice(0, 20);
  if (first.blood) d.blood = first.blood.slice(0, 10);
  if (first.shoeSize) d.shoeSize = first.shoeSize.slice(0, 20);
  const h = parseHeight(first.height); if (h) d.heightCm = h;
  const w = parseWeight(first.weight); if (w) d.weightKg = w;
  const mm = parseMeasure(first.measurements) || parseMeasure(first.bust);
  if (mm) d.measurements = mm;
  if (!d.measurements && first.bust) { const c = /(\d{2,3})\s*([A-K]{1,3})\b/.exec(first.bust); if (c) d.measurements = { raw: first.bust.slice(0, 40), bustIn: +c[1], cup: c[2] }; }
  if (!d.measurements) {
    const cm = (v) => { const m = /(\d{2,3})(?:\.\d+)?\s*cm/i.exec(String(v || '')); return m && +m[1] >= 40 && +m[1] <= 160 ? +m[1] : null; };
    const b = cm(first.breastCm), w = cm(first.waistCm), hp = cm(first.hipsCm);
    if (b || w || hp) { d.measurements = { raw: 'B' + (b || '?') + '-W' + (w || '?') + '-H' + (hp || '?') + ' cm' }; if (b) d.measurements.bustCm = b; if (w) d.measurements.waistCm = w; if (hp) d.measurements.hipsCm = hp; }
  }
  if (first.cup && /^[A-K]$/.test(first.cup)) { d.measurements = d.measurements || { raw: first.cup + ' cup' }; if (!d.measurements.cup) d.measurements.cup = first.cup; }
  if (first.fakeBoobs) { const v = yesNo(first.fakeBoobs); if (v !== null) d.boobs = v ? 'enhanced' : 'natural'; }
  else if (first.boobs) d.boobs = /natural/i.test(first.boobs) ? 'natural' : /fake|enhanc|implant|silicone/i.test(first.boobs) ? 'enhanced' : first.boobs.slice(0, 20).toLowerCase();
  if (first.butt) d.butt = first.butt.slice(0, 20).toLowerCase();
  if (first.tattoos) { const v = yesNo(first.tattoos); d.tattoos = v === null ? first.tattoos.slice(0, 40) : v; }
  if (first.piercings) { const v = yesNo(first.piercings); d.piercings = v === null ? first.piercings.slice(0, 40) : v; }
  if (first.uniqueVideos) { const n = parseInt(String(first.uniqueVideos).replace(/[,.]/g, ''), 10); if (n >= 0) d.uniqueVideos = n; }
  if (first.careerStatus) d.careerStatus = first.careerStatus.slice(0, 20);
  if (first.careerPeriod) d.careerPeriod = first.careerPeriod.slice(0, 40);
  if (first.starSign) d.starSign = first.starSign.slice(0, 20);
  if (isJavDbUrl && first.tags) {
    const cleanTags = first.tags.replace(/\bSuggest Tags\b/gi, '').split(/\s+[-–]\s+|\s*[,/]\s*/).map((x) => x.trim()).filter((x) => x && x.length >= 2 && x.length <= 35);
    if (cleanTags.length) d.tags = [...new Set(cleanTags)].slice(0, 15);
  }
  if (raw.studios && raw.studios.length) d.studios = raw.studios.slice(0, 25);
  if (raw.social && Object.keys(raw.social).length) d.social = raw.social; // every social / official link found on the profile (twitter, instagram, facebook, tiktok, youtube, ...)
  if (raw.rating > 0) { d.rating = raw.rating; if (raw.ratingVotes >= 0) d.ratingVotes = raw.ratingVotes; }
  if (raw.favorites >= 0 && raw.jdb) d.favorites = raw.favorites;
  if (raw.movieCount > 0) d.movieCount = raw.movieCount;
  const bio = String(first.bio || '').trim();
  if (bio.length >= 60 && !/coming soon/i.test(bio) && !/\bis a \d+ year old JAV Idol\b/i.test(bio)) d.bio = bio.slice(0, 600);
  if (raw.image && /^https?:\/\//i.test(raw.image)) d.image = raw.image.slice(0, 300);
  const coreKeys = isJavDbUrl
    ? ['birthDate', 'birthYear', 'age', 'debut', 'birthplace', 'country', 'heightCm', 'weightKg', 'measurements', 'hairColor', 'hairLength', 'eyes', 'ethnicity', 'studios', 'bodyType', 'tags', 'jpName', 'social']
    : ['birthDate', 'age', 'birthplace', 'country', 'heightCm', 'weightKg', 'measurements', 'hairColor', 'eyes', 'ethnicity', 'studios', 'bodyType'];
  const core = coreKeys.filter((k) => k in d);
  d.fieldCount = core.length;
  d.extra = Object.fromEntries(Object.entries(rawAll).filter(([k]) => !(raw.pairs || []).some((p) => p.k !== 'x' && p.label.toLowerCase() === k)).slice(0, 10));
  if (!Object.keys(d.extra).length) delete d.extra;
  return d;
}
