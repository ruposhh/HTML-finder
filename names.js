// names.js: opens ONE list page (an actress list) in a very light browser and returns only names + profile links.
// Light mode = JavaScript off and only the page document is loaded (no pictures, styles, fonts, scripts, videos).
// If that finds nothing, it tries once more with JavaScript on (still no pictures/styles/fonts/media).
import { isBlockedTitle } from './extract.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// runs INSIDE the browser page (must stay self-contained)
export function namesExtractor() {
  const re = /\/(actress|actresses|star|stars|babe|babes|jav-models|jav|model|models|pornstar|pornstars|cast|casts|idol|idols)\/([^/?#]+)\/?$/i;
  const badSlug = /^(page|list|top|new|popular|all|index|category|categories|tag|tags|search|login|register|rss|feed)$/i;
  const badText = /^(view|more|see|profile|next|prev|previous|read|click|all|show|videos?|photos?)\b/i;
  const titleCase = (s) => s.replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b([a-z])/g, (m) => m.toUpperCase());
  const isJavDb = /(^|\.)javdatabase\.com$/i.test(location.hostname || '');
  const found = new Map();

  if (isJavDb) {
    const cards = document.querySelectorAll('.facetwp-template .card, main#main .card');
    for (const card of cards) {
      if (card.closest('footer, #recentcomments, nav, .pagination, .breadcrumbs')) continue;
      if (card.querySelector('.movie-cover-thumb')) continue;
      const a = card.querySelector('.pcard a[href], .idol-thumb a[href]');
      if (!a) continue;
      let u;
      try { u = new URL(a.href); } catch { continue; }
      const m = /^\/idols\/([^/?#]+)\/?$/i.exec(u.pathname);
      if (!m) continue;
      let slug;
      try { slug = decodeURIComponent(m[1]); } catch { slug = m[1]; }
      if (badSlug.test(slug) || /^\d+$/.test(slug) || /\.(php|html?|aspx?)$/i.test(slug)) continue;
      const nameEl = card.querySelector('.pcard a[href]');
      const imgEl = card.querySelector('.idol-thumb img');
      let text = ((nameEl && nameEl.textContent) || a.getAttribute('title') || a.textContent || (imgEl && imgEl.alt) || '').replace(/\s+/g, ' ').trim();
      text = text.replace(/^#\d+\s*/, '').replace(/\(\s*[\d,.]+\s*\)\s*$/, '').trim();
      const name = text.length >= 2 && text.length <= 80 && !badText.test(text) ? text : titleCase(slug);
      const href = u.origin + u.pathname;
      const thumb = imgEl ? (imgEl.getAttribute('src') || imgEl.getAttribute('data-src') || '').trim() : '';
      const img = /^https?:\/\//i.test(thumb) ? thumb : '';
      const old = found.get(href);
      if (!old || (old.fromSlug && name !== titleCase(slug))) {
        found.set(href, { n: name, h: href, img: img || (old && old.img) || '', fromSlug: name === titleCase(slug) });
      }
    }
    return [...found.values()].map(({ n, h, img }) => (img ? { n, h, img } : { n, h })).slice(0, 12000);
  }

  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try { u = new URL(a.href); } catch { continue; }
    const m = re.exec(u.pathname);
    if (!m) continue;
    let slug;
    try { slug = decodeURIComponent(m[2]); } catch { slug = m[2]; }
    if (badSlug.test(slug) || /^\d+$/.test(slug) || /\.(php|html?|aspx?)$/i.test(slug)) continue;
    let text = (a.getAttribute('title') || a.textContent || (a.querySelector('img') || {}).alt || '').replace(/\s+/g, ' ').trim();
    text = text.replace(/^#\d+\s*/, '').replace(/\(\s*[\d,.]+\s*\)\s*$/, '').replace(/\b[\d,.]+\s*(videos?|movies?|titles?)\b.*$/i, '').trim();
    const name = text.length >= 2 && text.length <= 60 && !badText.test(text) ? text : titleCase(slug);
    const href = u.origin + u.pathname;
    const old = found.get(href);
    if (!old || (old.fromSlug && name !== titleCase(slug))) found.set(href, { n: name, h: href, fromSlug: name === titleCase(slug) });
  }
  // keep only the site that owns most of the links (drops stray external links)
  const hostOf = (h) => { try { return new URL(h).host; } catch { return ''; } };
  const cnt = {};
  for (const v of found.values()) cnt[hostOf(v.h)] = (cnt[hostOf(v.h)] || 0) + 1;
  const main = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
  return [...found.values()].filter((v) => hostOf(v.h) === main).map(({ n, h }) => ({ n, h })).slice(0, 12000);
}

async function tryMode(browser, url, mode, assertUrl, navTimeout) {
  const context = await browser.newContext({
    viewport: { width: 1100, height: 800 },
    userAgent: UA,
    javaScriptEnabled: mode === 'js',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  const allowed = mode === 'js' ? ['document', 'script', 'xhr', 'fetch'] : ['document'];
  await page.route('**/*', async (route) => {
    const req = route.request();
    const u = req.url();
    if (u.startsWith('data:') || u.startsWith('blob:') || u.startsWith('about:')) return route.continue();
    if (!allowed.includes(req.resourceType())) return route.abort();
    try { await assertUrl(u); } catch { return route.abort(); }
    return route.continue();
  });
  try {
    let resp = null;
    try {
      resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: navTimeout });
    } catch (e) {
      if (page.isClosed()) return { ok: false, error: 'navigation_failed' };
      if (!/Timeout/i.test(e.message)) return { ok: false, error: 'navigation_failed', permanent: /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED/.test(e.message) };
    }
    if (mode === 'js') await page.waitForTimeout(1500);
    const status = resp ? resp.status() : null;
    const title = await page.title().catch(() => '');
    if (isBlockedTitle(title) || status === 403 || status === 503) return { ok: false, error: 'blocked_by_site', status, permanent: true };
    if (status === 429) return { ok: false, error: 'rate_limited', status, permanent: true };
    if (status === 404 || status === 410) return { ok: false, error: 'not_found', status, permanent: true };
    const names = await page.evaluate(namesExtractor);
    if (!names.length) return { ok: false, error: 'no_names_found', status };
    return { ok: true, status, mode, title, finalUrl: page.url(), names };
  } finally {
    await context.close().catch(() => {});
  }
}

export async function collectNames(browser, inputUrl, { assertUrl, navTimeout = 20000 } = {}) {
  let url;
  try { url = await assertUrl(inputUrl); } catch (e) { return { ok: false, sourceUrl: inputUrl, error: 'bad_url', message: e.message }; }
  let last = { ok: false, error: 'unknown' };
  for (const mode of ['light', 'js']) {
    try { last = await tryMode(browser, url, mode, assertUrl, navTimeout); }
    catch (e) { last = { ok: false, error: 'browser_error', message: String(e.message || e).slice(0, 120) }; }
    if (last.ok || last.permanent) break;
  }
  return { sourceUrl: url, ...last };
}
