// jobs.js: background jobs. The phone sends the whole link list ONCE; the server does the work by itself.
// Results are kept in memory and saved to GitHub (if GITHUB_TOKEN + GITHUB_REPO are set) so they survive restarts.
// When a job finishes, a push notification is sent to the phone (works even when the app is closed).
import crypto from 'node:crypto';
import { collectDetails } from './details.js';
import { collectNames } from './names.js';

const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const GH_REPO = process.env.GITHUB_REPO || '';
const GH_DIR = (process.env.GITHUB_DIR || 'onair-data').replace(/^\/+|\/+$/g, '');
const hasGh = !!(GH_TOKEN && GH_REPO);
const CHUNK = 500; // records per saved file
const SAVE_EVERY_MS = 10 * 60 * 1000; // save unfinished chunk every 10 minutes
const MAX_JOB_URLS = Number(process.env.MAX_JOB_URLS || 30000);
const DELAY_MS = Number(process.env.DETAILS_DELAY_MS || 350);
const NAMES_DELAY_MS = Number(process.env.NAMES_DELAY_MS || 4000); // list pages are heavier: go slower
const COOLDOWN_MIN = [3, 10, 20, 30]; // pause for a host that blocks us (minutes), then try again
const PERMANENT = new Set(['blocked_by_site', 'not_found', 'no_details_found', 'no_names_found', 'bad_url']);

// ---------- "no photo" pictures (javdatabase shows the same grey "?" picture for idols without a photo) ----------
// details.js gives every picture a short fingerprint (imageHash). A fingerprint shared by PLACEHOLDER_MIN different idols (default 3)
// is learned as the "no photo" picture: the link is removed and hasPhoto:false is written. Learned fingerprints are kept in
// placeholders.json (GitHub) so the next jobs know them from the first profile. You can also pin them: PLACEHOLDER_HASHES=abc123,def456
const PH_MIN = Number(process.env.PLACEHOLDER_MIN || 3);
const placeholderHashes = new Set((process.env.PLACEHOLDER_HASHES || '').split(/[,\s]+/).filter(Boolean));
let phLoaded = false;
async function loadPlaceholders() {
  if (phLoaded) return;
  phLoaded = true;
  try { const t = await getText('placeholders.json'); if (t) for (const h of JSON.parse(t)) placeholderHashes.add(String(h)); } catch { /* ignore */ }
}
const stripPhoto = (d) => { delete d.image; d.hasPhoto = false; };
function noteHash(job, url, d) {
  if (!d || !d.imageHash) return;
  let set = job.hashUrls.get(d.imageHash);
  if (!set) job.hashUrls.set(d.imageHash, (set = new Set()));
  set.add(url);
}
function photoCheck(job, rec) {
  const d = rec.details;
  if (d && d.image && /\/unknown\.[a-z0-9]+(\?|#|$)/i.test(d.image)) stripPhoto(d);
  if (!d || !d.imageHash) return;
  noteHash(job, rec.url, d);
  if (!placeholderHashes.has(d.imageHash) && job.hashUrls.get(d.imageHash).size >= PH_MIN) {
    placeholderHashes.add(d.imageHash);
    put('placeholders.json', JSON.stringify([...placeholderHashes])).catch(() => {});
    jlog(job, '"ছবি নেই" ছবিটি চেনা গেছে (' + d.imageHash + '), আগের রেকর্ডগুলোও ঠিক করা হলো', 'ok');
    for (const r of job.records) if (r.ok && r.details && r.details.imageHash === d.imageHash) stripPhoto(r.details);
    job.savedCount = 0; // saved again with the fix
    job.lastSave = 0;
  }
  if (placeholderHashes.has(d.imageHash)) stripPhoto(d);
  else if (d.image) d.hasPhoto = true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jobs = new Map();

// ---------- GitHub storage (optional) ----------
const shas = new Map();
let chain = Promise.resolve();
const enqueue = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
const ghPath = (rel) => (rel ? GH_DIR + '/' + rel : GH_DIR);
function ghFetch(method, rel, body, accept) {
  const url = 'https://api.github.com/repos/' + GH_REPO + '/contents/' + ghPath(rel).split('/').map(encodeURIComponent).join('/');
  return fetch(url, {
    method,
    headers: {
      Authorization: 'Bearer ' + GH_TOKEN,
      Accept: accept || 'application/vnd.github+json',
      'User-Agent': 'onair-collector',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
function put(rel, text) {
  if (!hasGh) return Promise.resolve(true);
  return enqueue(async () => {
    const key = ghPath(rel);
    for (let attempt = 0; attempt < 3; attempt++) {
      const body = { message: 'onair: ' + rel, content: Buffer.from(text, 'utf8').toString('base64') };
      if (shas.has(key)) body.sha = shas.get(key);
      const res = await ghFetch('PUT', rel, body);
      if (res.ok) { const j = await res.json(); shas.set(key, j.content.sha); return true; }
      if (res.status === 409 || res.status === 422) {
        const m = await ghFetch('GET', rel);
        if (m.ok) { const j = await m.json(); shas.set(key, j.sha); } else shas.delete(key);
        continue;
      }
      if (res.status === 403 || res.status === 429) { await sleep(5000 * (attempt + 1)); continue; }
      throw new Error('GitHub ' + res.status);
    }
    throw new Error('GitHub save failed');
  });
}
async function getText(rel) {
  if (!hasGh) return null;
  const res = await ghFetch('GET', rel, null, 'application/vnd.github.raw+json');
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('GitHub ' + res.status);
  return res.text();
}
async function list(rel) {
  if (!hasGh) return [];
  const res = await ghFetch('GET', rel);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error('GitHub ' + res.status);
  const arr = await res.json();
  if (!Array.isArray(arr)) return [];
  for (const f of arr) if (f.type === 'file') shas.set(f.path, f.sha);
  return arr;
}
function del(rel) {
  if (!hasGh) return Promise.resolve(true);
  return enqueue(async () => {
    const key = ghPath(rel);
    let sha = shas.get(key);
    if (!sha) { const m = await ghFetch('GET', rel); if (m.ok) sha = (await m.json()).sha; else return true; }
    const res = await ghFetch('DELETE', rel, { message: 'onair: delete ' + rel, sha });
    shas.delete(key);
    return res.ok || res.status === 404;
  });
}

// ---------- job helpers ----------
const chunkName = (id, i) => id + '/r-' + String(i + 1).padStart(4, '0') + '.json';
const saveMeta = (job) => put(job.id + '/meta.json', JSON.stringify({
  id: job.id, type: job.type, label: job.label, skipEnough: job.skipEnough, createdAt: job.createdAt,
  status: job.status === 'done' || job.status === 'stopped' ? job.status : 'queued', finishedAt: job.finishedAt, urls: job.urls,
}));
const saveChunk = (job, i) => put(chunkName(job.id, i), JSON.stringify(job.records.slice(i * CHUNK, (i + 1) * CHUNK)));

function jlog(job, msg, type) {
  job.log.push({ t: Date.now(), m: msg, c: type || '' });
  if (job.log.length > 25) job.log.shift();
}
function addRecord(job, rec) {
  job.records.push(rec);
  job.index.set(rec.url, rec);
}
// Some sites redirect a missing profile to a general list page (e.g. "Top Trending Pornstars").
// That is not real actress data, so it must count as "no details found".
function isJunkDetails(rec) {
  if (!rec || !rec.ok || !rec.details) return false;
  const n = String(rec.details.name || '').trim().toLowerCase();
  if (/^(top trending pornstars|top pornstars|most popular pornstars|pornstars)$/.test(n)) return true;
  try {
    const listLike = (u) => /\/(pornstars|models|actresses|pornstar|girls)$/.test(new URL(u).pathname.replace(/\/+$/, ''));
    if (rec.finalUrl && listLike(rec.finalUrl) && !listLike(rec.url)) return true;
  } catch { /* ignore */ }
  return false;
}
const junkToFailure = (rec) => ({ url: rec.url, ok: false, error: 'no_details_found', message: 'redirected to a list page' });

function makeJob(meta, records) {
  const job = {
    id: meta.id, type: meta.type, label: meta.label || meta.id, skipEnough: !!meta.skipEnough,
    createdAt: meta.createdAt || Date.now(), finishedAt: meta.finishedAt || 0,
    status: meta.status === 'done' || meta.status === 'stopped' ? meta.status : 'queued',
    urls: meta.urls || [], records: [], index: new Map(), hashUrls: new Map(), skipped: new Set(), attempts: new Map(),
    stop: false, savedCount: 0, lastSave: Date.now(), log: [],
  };
  let fixed = false;
  for (const r of records || []) {
    if (meta.type === 'details' && isJunkDetails(r)) { addRecord(job, junkToFailure(r)); fixed = true; }
    else addRecord(job, r);
  }
  job.savedCount = fixed ? 0 : job.records.length; // fixed records get saved again
  return job;
}
async function maybeSave(job, force = false) {
  const n = job.records.length;
  if (n === job.savedCount) return;
  const fullChunks = Math.floor(n / CHUNK);
  const savedFull = Math.floor(job.savedCount / CHUNK);
  const due = force || Date.now() - job.lastSave >= SAVE_EVERY_MS;
  if (!due && fullChunks === savedFull) return;
  const upto = due ? Math.ceil(n / CHUNK) - 1 : fullChunks - 1;
  try {
    for (let i = savedFull; i <= upto; i++) await saveChunk(job, i);
    job.savedCount = due ? n : fullChunks * CHUNK;
    job.lastSave = Date.now();
  } catch (e) {
    jlog(job, 'GitHub-এ সেভ হয়নি (পরে আবার চেষ্টা হবে): ' + e.message, 'err');
    job.lastSave = Date.now() - SAVE_EVERY_MS + 60000;
  }
}
async function rewriteAll(job) {
  const total = Math.ceil(job.records.length / CHUNK);
  for (let i = 0; i < total; i++) await saveChunk(job, i);
  if (hasGh) {
    const files = await list(job.id);
    for (const f of files) {
      const m = /^r-(\d+)\.json$/.exec(f.name);
      if (m && Number(m[1]) > total) await del(job.id + '/' + f.name);
    }
  }
  job.savedCount = job.records.length;
  job.lastSave = Date.now();
}
function summary(j) {
  let ok = 0, fail = 0;
  for (const r of j.records) r.ok ? ok++ : fail++;
  return {
    id: j.id, type: j.type, label: j.label, status: j.status, total: j.urls.length,
    done: j.index.size + j.skipped.size, ok, fail, skipped: j.skipped.size,
    createdAt: j.createdAt, finishedAt: j.finishedAt, log: j.log.slice(-10),
  };
}

// ---------- push notifications (optional: needs the web-push package) ----------
let webpush = null;
let push = { subs: [] };
let vapid = null;
function deriveVapid(secret) {
  const priv = crypto.createHash('sha256').update('onair-vapid-v1:' + secret).digest();
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(priv);
  return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: priv.toString('base64url') };
}
const savePush = () => put('push.json', JSON.stringify({ subs: push.subs })).catch(() => {});
async function initPush() {
  try { webpush = (await import('web-push')).default; } catch { console.log('web-push নেই: নোটিফিকেশন বন্ধ থাকবে।'); return; }
  try { const t = await getText('push.json'); if (t) push = { subs: JSON.parse(t).subs || [] }; } catch { /* ignore */ }
  try {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    else if (process.env.VAPID_SECRET || process.env.API_TOKEN) vapid = deriveVapid(process.env.VAPID_SECRET || process.env.API_TOKEN);
    else vapid = webpush.generateVAPIDKeys();
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:onair@example.com', vapid.publicKey, vapid.privateKey);
  } catch (e) { console.log('VAPID সমস্যা:', e.message); webpush = null; }
}
async function notify(title, body, onlySub) {
  if (!webpush || !push.subs.length) return;
  const payload = JSON.stringify({ title, body, url: './' });
  const subs = onlySub ? [onlySub] : push.subs;
  let changed = false;
  for (const s of subs) {
    try { await webpush.sendNotification(s, payload, { TTL: 86400 }); }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { push.subs = push.subs.filter((x) => x.endpoint !== s.endpoint); changed = true; }
    }
  }
  if (changed) savePush();
}

// ---------- worker ----------
let deps = null;
let working = false;
let pingTimer = null;
function startPing() {
  if (pingTimer || !process.env.RENDER_EXTERNAL_URL) return;
  // keeps the free Render server awake while a job is running
  pingTimer = setInterval(() => { fetch(process.env.RENDER_EXTERNAL_URL + '/api/health').catch(() => {}); }, 8 * 60 * 1000);
}
function stopPing() { if (pingTimer) { clearInterval(pingTimer); pingTimer = null; } }
async function nap(job, ms) {
  for (let t = 0; t < ms && !job.stop; t += 1000) await sleep(Math.min(1000, ms - t));
}
function keyOf(u) {
  try {
    const parts = new URL(u).pathname.split('/').filter(Boolean);
    let k = parts[parts.length - 1] || '';
    if (k === 'pornstar' && parts.length > 1) k = parts[parts.length - 2];
    return decodeURIComponent(k).toLowerCase().replace(/\.pornstar$/, '');
  } catch { return u; }
}
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

async function runJob(job) {
  job.status = 'running';
  job.stop = false;
  deps.active(1);
  startPing();
  const have = new Map();
  const noteHave = (u, d) => {
    const k = keyOf(u);
    const h = have.get(k) || { h: false, m: false, b: false, c: false };
    if (d.heightCm) h.h = true;
    if (d.measurements) h.m = true;
    if (d.birthDate || d.age) h.b = true;
    if (d.country || d.birthplace) h.c = true;
    have.set(k, h);
  };
  const enough = (u) => { const h = have.get(keyOf(u)); return !!(h && h.h && h.m && h.b && h.c); };
  try {
    if (job.type === 'details') {
      await loadPlaceholders();
      for (const r of job.records) if (r.ok && r.details) { noteHave(r.url, r.details); noteHash(job, r.url, r.details); }
    }
    const opts = { assertUrl: deps.assertUrl, navTimeout: deps.navTimeout };
    const cool = new Map(); // host -> { until, level }
    const blocks = new Map(); // url -> times blocked
    outer: while (true) {
      const pending = job.urls.filter((u) => !job.index.has(u) && !job.skipped.has(u));
      if (!pending.length) break;
      let worked = false;
      for (const u of pending) {
        if (job.stop) break outer;
        const c = cool.get(hostOf(u));
        if (c && Date.now() < c.until) continue; // this site asked us to slow down: do other sites meanwhile
        if (job.type === 'details' && job.skipEnough && !/definebabe\.com$/.test(hostOf(u)) && enough(u)) { job.skipped.add(u); continue; }
        let r;
        try {
          const browser = await deps.getBrowser();
          r = job.type === 'names' ? await collectNames(browser, u, opts) : await collectDetails(browser, u, opts);
        } catch (e) {
          r = { ok: false, error: 'browser_error', message: String(e.message || e).slice(0, 120) };
          await deps.resetBrowser();
        }
        worked = true;
        let limited = false;
        if (r.ok) cool.delete(hostOf(u));
        if (r.ok && job.type === 'details' && isJunkDetails({ ok: true, url: u, finalUrl: r.finalUrl, details: r.details })) {
          r = { ok: false, error: 'no_details_found', message: 'redirected to a list page' };
        }
        if (r.ok && (job.type === 'names' ? Array.isArray(r.names) : r.details)) {
          if (job.type === 'names') {
            addRecord(job, { url: u, ok: true, mode: r.mode, finalUrl: r.finalUrl, title: r.title, names: r.names });
            jlog(job, hostOf(u) + ' ✓ ' + r.names.length + ' নাম', 'ok');
          } else {
            const rec = { url: u, ok: true, mode: r.mode, finalUrl: r.finalUrl, details: r.details };
            photoCheck(job, rec);
            addRecord(job, rec);
            noteHave(u, r.details);
            jlog(job, (r.details.name || keyOf(u)) + ' (' + hostOf(u).replace(/^www\./, '') + ') ✓ ' + r.details.fieldCount + ' তথ্য', 'ok');
          }
        } else {
          const err = r.error || 'unknown';
          if (err === 'blocked_by_site' && job.type === 'names') {
            // (names jobs only) Do not hammer a site that blocks us: pause that site, continue with others, try again later.
            const host = hostOf(u);
            const level = ((cool.get(host) || {}).level || 0) + 1;
            const bt = (blocks.get(u) || 0) + 1;
            blocks.set(u, bt);
            if (level > 6 || bt >= 5) {
              for (const x of pending) if (hostOf(x) === host && !job.index.has(x)) addRecord(job, { url: x, ok: false, error: 'blocked_by_site', message: '' });
              cool.delete(host);
              jlog(job, host + ' বারবার ব্লক করছে, বাকি লিংক ব্যর্থ ধরা হলো (পরে "ব্যর্থগুলো আবার" চাপুন)', 'err');
            } else {
              const mins = COOLDOWN_MIN[Math.min(level, COOLDOWN_MIN.length) - 1];
              cool.set(host, { until: Date.now() + mins * 60000, level });
              jlog(job, host + ' ব্লক করেছে, ' + mins + ' মিনিট বিরতি (অন্য সাইটের কাজ চলবে)', 'err');
            }
            await maybeSave(job);
            continue;
          }
          const t = (job.attempts.get(u) || 0) + 1;
          job.attempts.set(u, t);
          if (err === 'rate_limited') limited = true;
          if (!PERMANENT.has(err) && t < 3) jlog(job, keyOf(u) + ': ' + err + ' (আবার চেষ্টা হবে)');
          else {
            addRecord(job, { url: u, ok: false, error: err, message: r.message || '' });
            jlog(job, keyOf(u) + ' (' + hostOf(u).replace(/^www\./, '') + ') ✗ ' + err, 'err');
          }
        }
        await maybeSave(job);
        if (limited) { jlog(job, 'সাইট ধীরে যেতে বলছে, ৯০ সেকেন্ড বিরতি...', 'err'); await nap(job, 90000); }
        else await nap(job, job.type === 'names' ? NAMES_DELAY_MS + Math.floor(Math.random() * 2000) : DELAY_MS);
      }
      if (!worked && !job.stop) await nap(job, 15000); // only blocked sites are left: wait for the pause to end
    }
    if (job.stop) job.status = 'stopped';
    else { job.status = 'done'; job.finishedAt = Date.now(); }
  } catch (e) {
    console.error('job error', e);
    jlog(job, 'কাজ থেমে গেছে: ' + e.message, 'err');
    job.status = 'stopped';
  } finally {
    deps.active(-1);
    deps.armIdleClose();
  }
  try { await maybeSave(job, true); await saveMeta(job); } catch (e) { jlog(job, 'GitHub-এ সেভ হয়নি: ' + e.message, 'err'); }
  if (job.status === 'done') {
    const s = summary(job);
    let body;
    if (job.type === 'names') {
      const links = new Set();
      for (const r of job.records) if (r.ok) for (const n of r.names || []) links.add(n.h);
      body = job.label + ': ' + links.size + 'টি নাম পাওয়া গেছে।';
    } else body = job.label + ': সফল ' + s.ok + ', ব্যর্থ ' + s.fail + '।';
    await notify('কাজ শেষ ✅', body);
  }
}

async function worker() {
  if (working) return;
  working = true;
  try {
    while (true) {
      const job = [...jobs.values()].filter((j) => j.status === 'queued').sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!job) break;
      await runJob(job);
    }
  } finally {
    working = false;
    stopPing();
  }
}
const kick = () => { worker().catch((e) => console.error('worker', e)); };

async function loadAll() {
  if (!hasGh) return;
  try {
    const top = await list('');
    for (const d of top) {
      if (d.type !== 'dir') continue;
      try {
        const metaText = await getText(d.name + '/meta.json');
        if (!metaText) continue;
        const meta = JSON.parse(metaText);
        const files = (await list(d.name)).filter((f) => /^r-\d+\.json$/.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
        let records = [];
        for (const f of files) {
          const t = await getText(d.name + '/' + f.name);
          if (t) records = records.concat(JSON.parse(t));
        }
        const job = makeJob(meta, records);
        jobs.set(job.id, job);
      } catch (e) { console.error('load job failed', d.name, e.message); }
    }
    console.log('GitHub থেকে ' + jobs.size + 'টি কাজ লোড হয়েছে।');
  } catch (e) { console.error('GitHub load failed:', e.message); }
}

// ---------- routes ----------
export function registerJobs(app, d) {
  deps = d;
  const guard = (req, res, next) => (d.checkToken(req) ? next() : res.status(401).json({ error: 'Backend API Token সঠিক নয়।' }));

  app.get('/api/jobs', guard, (_req, res) => {
    res.json({ persistent: hasGh, push: !!webpush, jobs: [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map(summary) });
  });

  app.post('/api/jobs', guard, async (req, res) => {
    const { type, urls, skipEnough, label } = req.body || {};
    if (!['details', 'names'].includes(type)) return res.status(400).json({ error: 'কাজের ধরন ঠিক নয়।' });
    if (!Array.isArray(urls) || !urls.length) return res.status(400).json({ error: 'কমপক্ষে একটি লিংক দিন।' });
    const seen = new Set();
    const list2 = [];
    for (const raw of urls) {
      if (typeof raw !== 'string') continue;
      const u = raw.trim();
      if (u.length > 2048 || !/^https?:\/\/\S+$/i.test(u) || seen.has(u)) continue;
      seen.add(u);
      list2.push(u);
    }
    if (!list2.length) return res.status(400).json({ error: 'সঠিক কোনো লিংক পাওয়া যায়নি।' });
    if (list2.length > MAX_JOB_URLS) return res.status(400).json({ error: 'একটি কাজে সর্বোচ্চ ' + MAX_JOB_URLS + 'টি লিংক দেওয়া যাবে।' });
    const id = Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
    const job = makeJob({
      id, type, label: String(label || '').slice(0, 80) || (type === 'names' ? 'Names ' : 'Details ') + id,
      skipEnough: type === 'details' && skipEnough !== false, createdAt: Date.now(), status: 'queued', urls: list2,
    }, []);
    jobs.set(id, job);
    let saved = !hasGh;
    try { await saveMeta(job); saved = true; } catch (e) { console.error('save meta failed', e.message); }
    kick();
    res.json({ ok: true, id, accepted: list2.length, persistent: hasGh, saved });
  });

  app.get('/api/jobs/:id/results', guard, (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'কাজটি পাওয়া যায়নি।' });
    res.json({ job: summary(job), records: job.records });
  });

  app.post('/api/jobs/:id/stop', guard, async (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'কাজটি পাওয়া যায়নি।' });
    job.stop = true;
    if (job.status === 'queued') { job.status = 'stopped'; try { await saveMeta(job); } catch { /* ignore */ } }
    res.json({ ok: true });
  });

  app.post('/api/jobs/:id/resume', guard, (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'কাজটি পাওয়া যায়নি।' });
    if (job.status !== 'stopped') return res.status(409).json({ error: 'শুধু থামানো কাজ আবার চালু করা যায়।' });
    job.stop = false;
    job.status = 'queued';
    kick();
    res.json({ ok: true });
  });

  app.post('/api/jobs/:id/retry', guard, async (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'কাজটি পাওয়া যায়নি।' });
    if (job.status === 'running' || job.status === 'queued') return res.status(409).json({ error: 'আগে কাজটি থামান বা শেষ হতে দিন।' });
    const keep = job.records.filter((r) => r.ok);
    const n = job.records.length - keep.length;
    if (!n) return res.json({ ok: true, requeued: 0 });
    job.records = [];
    job.index = new Map();
    for (const r of keep) addRecord(job, r);
    job.attempts.clear();
    job.skipped.clear();
    job.stop = false;
    job.status = 'queued';
    job.finishedAt = 0;
    try { await rewriteAll(job); await saveMeta(job); } catch (e) { jlog(job, 'GitHub-এ সেভ হয়নি: ' + e.message, 'err'); }
    kick();
    res.json({ ok: true, requeued: n });
  });

  app.delete('/api/jobs/:id', guard, async (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'কাজটি পাওয়া যায়নি।' });
    if (job.status === 'running') return res.status(409).json({ error: 'আগে কাজটি থামান।' });
    jobs.delete(job.id);
    if (hasGh) {
      (async () => {
        try { for (const f of await list(job.id)) await del(job.id + '/' + f.name); } catch (e) { console.error('delete failed', e.message); }
      })();
    }
    res.json({ ok: true });
  });

  app.get('/api/push/key', guard, (_req, res) => res.json({ enabled: !!webpush, key: webpush && vapid ? vapid.publicKey : null }));

  app.post('/api/push/subscribe', guard, async (req, res) => {
    const s = req.body?.subscription;
    if (!webpush) return res.status(503).json({ error: 'Server-এ web-push চালু নেই।' });
    if (!s || typeof s.endpoint !== 'string' || !s.keys) return res.status(400).json({ error: 'Subscription ঠিক নয়।' });
    const isNew = !push.subs.some((x) => x.endpoint === s.endpoint);
    push.subs = push.subs.filter((x) => x.endpoint !== s.endpoint);
    push.subs.push({ endpoint: s.endpoint, keys: s.keys });
    if (push.subs.length > 20) push.subs = push.subs.slice(-20);
    await savePush();
    res.json({ ok: true });
    if (isNew) notify('নোটিফিকেশন চালু হয়েছে ✅', 'কাজ শেষ হলে এভাবে জানানো হবে।', { endpoint: s.endpoint, keys: s.keys });
  });

  // save unfinished progress when Render restarts the server
  process.on('SIGTERM', async () => {
    try {
      await Promise.race([
        (async () => { for (const j of jobs.values()) if (j.status === 'running') await maybeSave(j, true); })(),
        sleep(20000),
      ]);
    } catch { /* ignore */ }
    process.exit(0);
  });

  initPush().catch(() => {});
  loadAll().then(kick).catch(() => {});
}
