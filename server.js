import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import dns from 'node:dns/promises';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectDetails } from './details.js';
import { collectNames } from './names.js';
import { registerJobs } from './jobs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// Render runs behind a proxy: use the real client IP for rate limiting.
app.set('trust proxy', 1);
// Lightweight health check. Must stay BEFORE the rate limiter and independent of scraping.
app.get('/api/health', cors(), (_req, res) => res.status(200).json({ ok: true, service: 'HTML Collector Playwright API', maxUrls: Number(process.env.MAX_URLS || 10) }));
const PORT = Number(process.env.PORT || 3000);
const MAX_URLS = Number(process.env.MAX_URLS || 10);
const NAV_TIMEOUT = Number(process.env.NAV_TIMEOUT_MS || 30000);
const MAX_HTML_BYTES = Number(process.env.MAX_HTML_BYTES || 5 * 1024 * 1024);
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT || 1);
let activeCollects = 0;
// Details mode (light): small batches, a time budget per request, one shared browser.
const DETAILS_MAX_URLS = Number(process.env.DETAILS_MAX_URLS || 20);
const DETAILS_BUDGET_MS = Number(process.env.DETAILS_BUDGET_MS || 75000);
const DETAILS_DELAY_MS = Number(process.env.DETAILS_DELAY_MS || 350);
const DETAILS_RATE_LIMIT = Number(process.env.DETAILS_RATE_LIMIT || 600);
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);

app.use(cors({ origin(origin, cb) {
  if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) return cb(null, true);
  return cb(new Error('এই Origin অনুমোদিত নয়। ALLOWED_ORIGINS সেট করুন।'));
}}));
app.use(express.json({ limit: '8mb' }));
app.use('/api/collect', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use('/api/names', rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.NAMES_RATE_LIMIT || 600), standardHeaders: 'draft-7', legacyHeaders: false }));
app.use('/api/details', rateLimit({ windowMs: 15 * 60 * 1000, limit: DETAILS_RATE_LIMIT, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use(express.static(__dirname));

function isPublicAddress(address) {
  try { return ipaddr.parse(address).range() === 'unicast'; } catch { return false; }
}

async function assertPublicUrl(value) {
  let u;
  try { u = new URL(value); } catch { throw new Error('সঠিক URL নয়: ' + value); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('শুধু HTTP/HTTPS URL গ্রহণযোগ্য।');
  if (u.username || u.password) throw new Error('URL-এর মধ্যে username/password ব্যবহার করা যাবে না।');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error('Local/private host অনুমোদিত নয়।');
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new Error('Private বা reserved IP অনুমোদিত নয়।');
  } else {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!records.length || records.some(r => !isPublicAddress(r.address))) throw new Error('Host public IP-তে resolve হচ্ছে না।');
  }
  return u.href;
}

async function collectOne(browser, inputUrl, index) {
  const safeUrl = await assertPublicUrl(inputUrl);
  const context = await browser.newContext({
    viewport: { width: 1365, height: 900 },
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    ignoreHTTPSErrors: false
  });
  const page = await context.newPage();
  const assets = new Map();
  const blocked = [];

  // Validate every top-level, redirect and subresource request to reduce SSRF risk.
  await page.route('**/*', async route => {
    const requestUrl = route.request().url();
    if (['data:', 'blob:', 'about:'].some(prefix => requestUrl.startsWith(prefix))) return route.continue();
    try {
      const safe = await assertPublicUrl(requestUrl);
      const type = route.request().resourceType();
      if (!['document', 'stylesheet', 'script', 'image', 'font', 'media', 'xhr', 'fetch', 'other'].includes(type)) {
        return route.abort();
      }
      assets.set(safe, { url: safe, type });
      return route.continue();
    } catch (e) {
      blocked.push({ url: requestUrl, reason: e.message });
      return route.abort();
    }
  });

  let response = null;
  let navigationError = null;
  try {
    response = await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
    // Let client-side rendering and late DOM updates settle without waiting forever for analytics sockets.
    await page.waitForTimeout(2500);
    try { await page.waitForLoadState('networkidle', { timeout: 5000 }); } catch { /* busy sites may never be idle */ }
  } catch (e) {
    navigationError = e.message;
    // A page may have committed and rendered despite a timeout; collect it if possible.
    if (page.isClosed()) throw e;
  }

  const renderedHtml = await page.content().catch(() => '');
  const originalHtml = response ? await response.text().catch(() => '') : '';
  const details = await page.evaluate(() => ({
    title: document.title || '',
    finalUrl: location.href,
    description: document.querySelector('meta[name="description"]')?.content || '',
    canonical: document.querySelector('link[rel="canonical"]')?.href || '',
    text: document.body?.innerText || '',
    links: [...document.querySelectorAll('a[href]')].map(a => a.href).filter(Boolean),
    imageUrls: [...document.querySelectorAll('img[src], source[src]')].map(e => e.src).filter(Boolean),
    stylesheets: [...document.querySelectorAll('link[rel="stylesheet"]')].map(e => e.href).filter(Boolean),
    scripts: [...document.querySelectorAll('script[src]')].map(e => e.src).filter(Boolean)
  })).catch(() => ({ title: '', finalUrl: safeUrl, description: '', canonical: '', text: '', links: [], imageUrls: [], stylesheets: [], scripts: [] }));

  const bytes = Buffer.byteLength(renderedHtml) + Buffer.byteLength(originalHtml);
  if (bytes > MAX_HTML_BYTES) {
    await context.close();
    throw new Error(`HTML সাইজ সীমা অতিক্রম করেছে (${(bytes / 1024 / 1024).toFixed(1)} MB)।`);
  }
  const result = {
    index,
    sourceUrl: safeUrl,
    finalUrl: details.finalUrl,
    title: details.title,
    status: response?.status() ?? null,
    contentType: response?.headers()?.['content-type'] || '',
    originalHtml,
    renderedHtml,
    assets: [...assets.values()],
    pageInfo: details,
    blockedRequests: blocked,
    navigationWarning: navigationError
  };
  await context.close();
  return result;
}

app.post('/api/collect', async (req, res) => {
  if (process.env.API_TOKEN && req.get('x-api-token') !== process.env.API_TOKEN) return res.status(401).json({ error: 'Backend API Token সঠিক নয়।' });
  const urls = req.body?.urls;
  if (!Array.isArray(urls) || urls.length === 0) return res.status(400).json({ error: 'কমপক্ষে একটি URL দিন।' });
  if (urls.length > MAX_URLS) return res.status(400).json({ error: `একবারে সর্বোচ্চ ${MAX_URLS}টি URL দেওয়া যাবে।` });
  if (urls.some(u => typeof u !== 'string' || u.length > 2048)) return res.status(400).json({ error: 'URL-এর ফরম্যাট বা দৈর্ঘ্য সঠিক নয়।' });

  if (activeCollects >= MAX_CONCURRENT) return res.status(503).json({ error: 'Server ব্যস্ত আছে। আগের সংগ্রহ শেষ হলে আবার চেষ্টা করুন।' });
  activeCollects++;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const results = [];
    for (let i = 0; i < urls.length; i++) {
      try { results.push({ ok: true, ...(await collectOne(browser, urls[i], i)) }); }
      catch (e) { results.push({ ok: false, index: i, sourceUrl: urls[i], error: e.message }); }
    }
    res.json({ results });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Browser engine চালু করা যায়নি: ' + e.message });
  } finally {
    activeCollects--;
    if (browser) await browser.close().catch(() => {});
  }
});

// ---------- Details mode: only the profile details (age, birth place, size, hair, studios ...), not the whole page ----------
let sharedBrowser = null;
let sharedPages = 0;
let idleTimer = null;
async function getBrowser() {
  if (sharedBrowser && !sharedBrowser.isConnected()) sharedBrowser = null;
  // restart now and then so memory never grows on the small free plan
  if (sharedBrowser && sharedPages >= 120) { await sharedBrowser.close().catch(() => {}); sharedBrowser = null; }
  if (!sharedBrowser) {
    sharedBrowser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-extensions', '--mute-audio'] });
    sharedBrowser.on('disconnected', () => { sharedBrowser = null; });
    sharedPages = 0;
  }
  return sharedBrowser;
}
function armIdleClose() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    if (activeCollects === 0 && sharedBrowser) { await sharedBrowser.close().catch(() => {}); sharedBrowser = null; }
  }, 120000);
}

app.post('/api/details', async (req, res) => {
  if (process.env.API_TOKEN && req.get('x-api-token') !== process.env.API_TOKEN) return res.status(401).json({ error: 'Backend API Token সঠিক নয়।' });
  const urls = req.body?.urls;
  if (!Array.isArray(urls) || urls.length === 0) return res.status(400).json({ error: 'কমপক্ষে একটি URL দিন।' });
  if (urls.length > DETAILS_MAX_URLS) return res.status(400).json({ error: `একবারে সর্বোচ্চ ${DETAILS_MAX_URLS}টি URL দেওয়া যাবে।` });
  if (urls.some(u => typeof u !== 'string' || u.length > 2048)) return res.status(400).json({ error: 'URL-এর ফরম্যাট বা দৈর্ঘ্য সঠিক নয়।' });
  if (activeCollects >= MAX_CONCURRENT) return res.status(503).json({ error: 'Server ব্যস্ত আছে। আগের সংগ্রহ শেষ হলে আবার চেষ্টা করুন।' });
  activeCollects++;
  const t0 = Date.now();
  try {
    const results = [];
    for (let i = 0; i < urls.length; i++) {
      if (Date.now() - t0 > DETAILS_BUDGET_MS) { results.push({ ok: false, url: urls[i], error: 'time_budget', skipped: true }); continue; }
      let r;
      try {
        const browser = await getBrowser();
        sharedPages++;
        r = await collectDetails(browser, urls[i], { assertUrl: assertPublicUrl, navTimeout: NAV_TIMEOUT > 20000 ? 20000 : NAV_TIMEOUT });
      } catch (e) {
        r = { ok: false, url: urls[i], error: 'browser_error', message: String(e.message || e).slice(0, 120) };
        if (sharedBrowser) { await sharedBrowser.close().catch(() => {}); sharedBrowser = null; }
      }
      results.push(r);
      if (i < urls.length - 1) await new Promise(r2 => setTimeout(r2, DETAILS_DELAY_MS));
    }
    res.json({ results, elapsedMs: Date.now() - t0 });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Details সংগ্রহে সমস্যা: ' + e.message });
  } finally {
    activeCollects--;
    armIdleClose();
  }
});

// ---------- Names mode: only actress names + profile links from list pages (no HTML saved) ----------
app.post('/api/names', async (req, res) => {
  if (process.env.API_TOKEN && req.get('x-api-token') !== process.env.API_TOKEN) return res.status(401).json({ error: 'Backend API Token সঠিক নয়।' });
  const urls = req.body?.urls;
  if (!Array.isArray(urls) || urls.length === 0) return res.status(400).json({ error: 'কমপক্ষে একটি URL দিন।' });
  if (urls.length > DETAILS_MAX_URLS) return res.status(400).json({ error: `একবারে সর্বোচ্চ ${DETAILS_MAX_URLS}টি URL দেওয়া যাবে।` });
  if (urls.some(u => typeof u !== 'string' || u.length > 2048)) return res.status(400).json({ error: 'URL-এর ফরম্যাট বা দৈর্ঘ্য সঠিক নয়।' });
  if (activeCollects >= MAX_CONCURRENT) return res.status(503).json({ error: 'Server ব্যস্ত আছে। আগের সংগ্রহ শেষ হলে আবার চেষ্টা করুন।' });
  activeCollects++;
  const t0 = Date.now();
  try {
    const results = [];
    for (let i = 0; i < urls.length; i++) {
      if (Date.now() - t0 > DETAILS_BUDGET_MS) { results.push({ ok: false, index: i, sourceUrl: urls[i], error: 'time_budget' }); continue; }
      let r;
      try {
        const browser = await getBrowser();
        sharedPages++;
        r = await collectNames(browser, urls[i], { assertUrl: assertPublicUrl, navTimeout: NAV_TIMEOUT > 20000 ? 20000 : NAV_TIMEOUT });
      } catch (e) {
        r = { ok: false, sourceUrl: urls[i], error: 'browser_error', message: String(e.message || e).slice(0, 120) };
        if (sharedBrowser) { await sharedBrowser.close().catch(() => {}); sharedBrowser = null; }
      }
      results.push({ index: i, ...r, error: r.ok ? undefined : (r.error + (r.message ? ': ' + r.message : '')) });
      if (i < urls.length - 1) await new Promise(r2 => setTimeout(r2, DETAILS_DELAY_MS));
    }
    res.json({ results, elapsedMs: Date.now() - t0 });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Names সংগ্রহে সমস্যা: ' + e.message });
  } finally {
    activeCollects--;
    armIdleClose();
  }
});

process.on('unhandledRejection', err => console.error('unhandledRejection:', err));
process.on('uncaughtException', err => console.error('uncaughtException:', err));

// Background jobs (links are sent once, the server works by itself and saves results)
registerJobs(app, {
  checkToken: (req) => !process.env.API_TOKEN || req.get('x-api-token') === process.env.API_TOKEN,
  getBrowser: async () => { const b = await getBrowser(); sharedPages++; return b; },
  resetBrowser: async () => { if (sharedBrowser) { await sharedBrowser.close().catch(() => {}); sharedBrowser = null; } },
  armIdleClose,
  active: (n) => { activeCollects += n; },
  assertUrl: assertPublicUrl,
  navTimeout: NAV_TIMEOUT > 20000 ? 20000 : NAV_TIMEOUT,
});

const server = app.listen(PORT, '0.0.0.0', () => console.log(`HTML Collector API listening on ${PORT}`));
// Avoid sporadic 502 from the Render proxy reusing idle connections.
server.keepAliveTimeout = 120000;
server.headersTimeout = 121000;
