// details.js: opens ONE profile page in a light browser and returns only the details (small JSON).
// Light mode = JavaScript off and only the page document is loaded (no pictures, styles, fonts, scripts, videos).
// If that finds too little, it tries once more with JavaScript on (still no pictures/styles/fonts/media).
import { pageExtractor, normalizeDetails, isBlockedTitle } from './extract.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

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
    if (mode === 'js') await page.waitForTimeout(1200);
    const status = resp ? resp.status() : null;
    const title = await page.title().catch(() => '');
    if (isBlockedTitle(title) || status === 403 || status === 503) return { ok: false, error: 'blocked_by_site', status, permanent: true };
    if (status === 429) return { ok: false, error: 'rate_limited', status, permanent: true };
    if (status === 404 || status === 410) return { ok: false, error: 'not_found', status, permanent: true };
    const raw = await page.evaluate(pageExtractor);
    const details = normalizeDetails(raw, url);
    if ((details.fieldCount || 0) < 1) return { ok: false, error: 'no_details_found', status, lines: raw.lineCount };
    return { ok: true, status, mode, finalUrl: page.url(), details };
  } finally {
    await context.close().catch(() => {});
  }
}

export async function collectDetails(browser, inputUrl, { assertUrl, navTimeout = 20000 } = {}) {
  let url;
  try { url = await assertUrl(inputUrl); } catch (e) { return { ok: false, url: inputUrl, error: 'bad_url', message: e.message }; }
  let last = { ok: false, error: 'unknown' };
  let best = null;
  for (const mode of ['light', 'js']) {
    try { last = await tryMode(browser, url, mode, assertUrl, navTimeout); }
    catch (e) { last = { ok: false, error: 'browser_error', message: String(e.message || e).slice(0, 120) }; }
    if (last.ok && (!best || last.details.fieldCount > best.details.fieldCount)) best = last;
    if (last.permanent) break;
    if (best && best.details.fieldCount >= 4) break; // enough found, no need for the slower JavaScript pass
  }
  return { url, ...(best || last) };
}
