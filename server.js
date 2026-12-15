require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const { localDb, checkMysqlConnection, getUseMysql, getMysqlPool } = require('./database/db');
const supabaseDb = require('./database/supabase');

const ENV_JWT_SECRET = process.env.JWT_SECRET;
if (process.env.NODE_ENV === 'production' && (!ENV_JWT_SECRET || ENV_JWT_SECRET.length < 32)) {
  console.error('FATAL: JWT_SECRET must be set to at least 32 characters in production.');
  process.exit(1);
}
const JWT_SECRET = ENV_JWT_SECRET || (() => {
  console.warn('[SECURITY WARNING] JWT_SECRET not set in .env; using ephemeral CSPRNG secret for this runtime. Set JWT_SECRET (32+ chars) in .env.');
  return crypto.randomBytes(32).toString('hex');
})();

const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security Headers Middleware
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'");
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Origin-Restricted CORS Handler
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const host = req.headers.host;
  const isSameOrigin = origin && host && (
    origin === `https://${host}` ||
    origin === `http://${host}`
  );
  const isAllowedConfigured = origin && ALLOWED_ORIGINS.includes(origin);

  if (isSameOrigin || isAllowedConfigured) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  } else if (origin && req.method === 'OPTIONS') {
    return res.status(403).json({ error: 'Cross-origin request blocked by CORS policy' });
  }
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// Strip prototype-pollution keys recursively from request bodies
function stripProtoKeys(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(stripProtoKeys);
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    clean[k] = stripProtoKeys(v);
  }
  return clean;
}

app.use(express.json({ limit: '100kb' }));
app.use((req, res, next) => {
  if (req.body && typeof req.body === 'object') req.body = stripProtoKeys(req.body);
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

// Lightweight zero-dependency in-memory rate limiter
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 30, keyPrefix = 'rl', message = 'Too many requests, please try again later.' }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, rec] of hits.entries()) {
      if (now > rec.resetAt) hits.delete(k);
    }
  }, Math.min(windowMs, 5 * 60 * 1000)).unref();

  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    let rec = hits.get(key);
    if (!rec || now > rec.resetAt) {
      rec = { count: 0, resetAt: now + windowMs };
      hits.set(key, rec);
    }
    rec.count += 1;
    if (rec.count > max) {
      return res.status(429).json({ error: message });
    }
    next();
  };
}

const authLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 20, keyPrefix: 'auth', message: 'Too many authentication attempts. Please wait 15 minutes.' });
const pinVerifyLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 12, keyPrefix: 'pin', message: 'Too many PIN verification attempts. Try again later.' });
const trackLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: 'track', message: 'Too many tracking requests. Please slow down.' });
const writeLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 60, keyPrefix: 'write', message: 'Rate limit exceeded. Please try again later.' });

// OTP + verification helpers (customer auth only)
const otpLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: 'otp', message: 'Too many OTP requests. Please wait 15 minutes and try again.' });
const otpVerifyLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 15, keyPrefix: 'otpverify', message: 'Too many verification attempts. Please try again later.' });
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_MS = 60 * 1000;

function generateOtp6() { return String(crypto.randomInt(100000, 1000000)); }
function hashOtp(purpose, target, code) {
  return crypto.createHmac('sha256', JWT_SECRET).update(`${purpose}|${String(target).toLowerCase()}|${String(code)}`).digest('hex');
}
function normalizeEmail(v) { return String(v || '').trim().toLowerCase().slice(0, 200); }
function isValidEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }
function maskEmail(email) {
  const e = normalizeEmail(email); const parts = e.split('@'); const u = parts[0]||''; const d = parts[1]||'';
  if (!d) return e; const head = u.slice(0,2); return head + '*'.repeat(Math.max(2,u.length-2)) + '@' + d;
}
function maskPhone(phone) { const p = normalizePhone10(phone); return p ? '******' + p.slice(-4) : ''; }

async function sendEmailOtp(email, code, purposeLabel) {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = String(process.env.SMTP_SECURE || 'false') === 'true';
  const user = process.env.SMTP_EMAIL;
  const pass = process.env.SMTP_APP_PASSWORD;
  const fromName = process.env.SMTP_FROM_NAME || 'Aashvi Hub';
  if (!user || !pass) {
    console.log('[DEV OTP][email] ' + email + ' (' + purposeLabel + '): ' + code + ' (SMTP not configured - set SMTP_EMAIL/SMTP_APP_PASSWORD)');
    return { delivered: false, dev: true, channel: 'email', message: 'SMTP not configured. Dev OTP logged on server console.' };
  }
  let nodemailer;
  try { nodemailer = require('nodemailer'); } catch (e) {
    console.log('[DEV OTP][email] ' + email + ' (' + purposeLabel + '): ' + code + ' (nodemailer not installed)');
    return { delivered: false, dev: true, channel: 'email', message: 'nodemailer missing. Run npm install. Dev OTP logged on server console.' };
  }
  const transporter = nodemailer.createTransport({ host, port, secure, auth: { user, pass } });
  await transporter.sendMail({
    from: '"' + fromName + '" <' + user + '>',
    to: email,
    subject: purposeLabel + ' - Aashvi Hub',
    text: 'Your Aashvi Hub ' + purposeLabel + ' is ' + code + '. It is valid for 5 minutes. Do not share this code.',
    html: '<div style="font-family:Arial,sans-serif;line-height:1.6;color:#0f172a"><h2 style="margin:0 0 8px;color:#0b7a48">Aashvi Hub</h2><p>Your ' + purposeLabel + ' is:</p><div style="font-size:28px;font-weight:800;letter-spacing:6px;margin:12px 0;color:#0b7a48">' + code + '</div><p>This code is valid for <b>5 minutes</b>. Do not share it with anyone.</p></div>'
  });
  return { delivered: true, dev: false, channel: 'email' };
}

async function sendPhoneOtp(phone, code, purposeLabel) {
  const provider = String(process.env.SMS_PROVIDER || 'fast2sms').toLowerCase();
  const apiKey = process.env.SMS_API_KEY;
  if (!apiKey) {
    console.log('[DEV OTP][phone] ' + phone + ' (' + purposeLabel + '): ' + code + ' (SMS_API_KEY not configured)');
    return { delivered: false, dev: true, channel: 'phone', message: 'SMS provider not configured. Dev OTP logged on server console.' };
  }
  try {
    if (provider === 'twilio') {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      const from = process.env.TWILIO_FROM_NUMBER;
      if (!sid || !from) throw new Error('Twilio config incomplete');
      const body = new URLSearchParams({ To: '+91' + phone, From: from, Body: 'Aashvi Hub ' + purposeLabel + ': ' + code + '. Valid for 5 minutes.' });
      const resp = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + sid + '/Messages.json', {
        method: 'POST',
        headers: { 'Authorization': 'Basic ' + Buffer.from(sid + ':' + apiKey).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
        body
      });
      if (!resp.ok) throw new Error('Twilio send failed');
      return { delivered: true, dev: false, channel: 'phone' };
    }
    const resp = await fetch('https://www.fast2sms.com/dev/bulkV2', {
      method: 'POST',
      headers: { 'authorization': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ route: 'otp', variables_values: code, numbers: phone })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.return === false) throw new Error(data.message || 'Fast2SMS send failed');
    return { delivered: true, dev: false, channel: 'phone' };
  } catch (e) {
    console.warn('[OTP SMS] send failed:', e.message);
    console.log('[DEV OTP][phone] ' + phone + ' (' + purposeLabel + '): ' + code + ' (fallback after SMS error)');
    return { delivered: false, dev: true, channel: 'phone', message: 'SMS send failed; dev OTP logged on server console.' };
  }
}

async function createAndDispatchOtp({ purpose, channel, target, meta }) {
  const code = generateOtp6();
  const code_hash = hashOtp(purpose, target, code);
  const expires_at = new Date(Date.now() + OTP_TTL_MS).toISOString();
  const record = { purpose, channel, target: String(target).toLowerCase(), code_hash, expires_at, attempts: 0, max_attempts: OTP_MAX_ATTEMPTS, consumed: false, meta: meta || {}, created_at: new Date().toISOString() };
  if (supabaseDb.isConfigured() && supabaseDb.createOtpRecord) {
    try { await supabaseDb.createOtpRecord(record); } catch (e) { console.warn('[OTP] supabase create failed:', e.message); }
  }
  if (localDb.createOtpRecord) await localDb.createOtpRecord(record);
  const purposeLabel = purpose === 'reset_password' ? 'Password Reset OTP' : (channel === 'email' ? 'Email Verification OTP' : 'Phone Verification OTP');
  let delivery;
  if (channel === 'email') delivery = await sendEmailOtp(target, code, purposeLabel);
  else delivery = await sendPhoneOtp(target, code, purposeLabel);
  return { delivery, expires_in_sec: 300 };
}

async function verifyOtpRecord({ purpose, channel, target, code }) {
  const cleanTarget = String(target).toLowerCase();
  let rec = null;
  if (supabaseDb.isConfigured() && supabaseDb.getLatestOtpRecord) {
    try { rec = await supabaseDb.getLatestOtpRecord({ purpose, channel, target: cleanTarget }); } catch (e) { /* fallback */ }
  }
  if (!rec && localDb.getLatestOtpRecord) rec = await localDb.getLatestOtpRecord({ purpose, channel, target: cleanTarget });
  if (!rec) return { ok: false, reason: 'OTP not found. Please request a new OTP.' };
  if (rec.consumed) return { ok: false, reason: 'OTP already used. Please request a new OTP.' };
  if (new Date(rec.expires_at).getTime() < Date.now()) return { ok: false, reason: 'OTP expired. Please request a new OTP.' };
  if (Number(rec.attempts || 0) >= Number(rec.max_attempts || OTP_MAX_ATTEMPTS)) return { ok: false, reason: 'Maximum verification attempts exceeded. Please request a new OTP.' };
  const expected = String(rec.code_hash || '');
  const actual = hashOtp(purpose, cleanTarget, String(code || '').trim());
  let match = false;
  try { match = expected.length === actual.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual)); } catch(e) { match = false; }
  if (!match) {
    const attempts = Number(rec.attempts || 0) + 1;
    if (supabaseDb.isConfigured() && supabaseDb.incrementOtpAttempts) { try { await supabaseDb.incrementOtpAttempts(rec.id, attempts); } catch (e) {} }
    if (localDb.incrementOtpAttempts) await localDb.incrementOtpAttempts(rec.id, attempts);
    return { ok: false, reason: 'Invalid OTP. Please try again.' };
  }
  if (supabaseDb.isConfigured() && supabaseDb.consumeOtpRecord) { try { await supabaseDb.consumeOtpRecord(rec.id); } catch (e) {} }
  if (localDb.consumeOtpRecord) await localDb.consumeOtpRecord(rec.id);
  return { ok: true, record: rec };
}

function ensureSignupSessionStore() { if (!global.__signupSessions) global.__signupSessions = new Map(); return global.__signupSessions; }
function cleanupSignupSessions() { const store = ensureSignupSessionStore(); const now = Date.now(); for (const [k,v] of store.entries()) { if (!v || v.expiresAt < now) store.delete(k); } }
function createSignupSession(payload) { cleanupSignupSessions(); const store = ensureSignupSessionStore(); const id = crypto.randomBytes(24).toString('hex'); store.set(id, { ...payload, id, emailVerified: false, phoneVerified: false, expiresAt: Date.now() + 15 * 60 * 1000 }); return id; }
function getSignupSession(id) { cleanupSignupSessions(); return ensureSignupSessionStore().get(String(id || '')) || null; }
function updateSignupSession(id, patch) { const store = ensureSignupSessionStore(); const cur = getSignupSession(id); if (!cur) return null; const next = { ...cur, ...patch }; store.set(id, next); return next; }
function deleteSignupSession(id) { ensureSignupSessionStore().delete(String(id || '')); }

function isBcryptHash(v) { return typeof v === 'string' && /^$2[aby]$d{2}$[./A-Za-z0-9]{53}$/.test(v); }
function verifyPassword(input, storedHash) {
  const hash = String(storedHash || '');
  if (!hash) return false;
  if (isBcryptHash(hash)) { try { return bcrypt.compareSync(String(input), hash); } catch { return false; } }
  // Legacy plain-text fallback (migrate on successful login)
  const a = Buffer.from(hash);
  const b = Buffer.from(String(input));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function persistPasswordHashEverywhere(userId, phone, hash) {
  if (localDb.updateUserPassword) await localDb.updateUserPassword({ id: userId, phone, password_hash: hash });
  if (supabaseDb.isConfigured() && supabaseDb.updateUserPassword) { try { await supabaseDb.updateUserPassword({ id: userId, phone, password_hash: hash }); } catch(e) { console.warn('[password] supabase sync failed', e.message); } }
}
function customerTokenPayload(user) { return { id: user.id, name: user.name, phone: user.phone, email: user.email || '', role: 'customer', pv: Number(user.password_version || 0) }; }


// Helper: safe async route wrapper (sanitizes 5xx internals)
const wrap = fn => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(err => {
    console.error('[API Error]', err);
    const status = err.status || 500;
    const msg = status >= 500 ? 'Internal server error' : (err.message || 'Request failed');
    res.status(status).json({ error: msg });
  });
};

// Unified Settings helper
async function getSettings() {
  if (supabaseDb.isConfigured()) {
    try {
      const s = await supabaseDb.getSettings();
      if (s && Object.keys(s).length) return s;
    } catch (e) {
      console.warn('Supabase getSettings failed, using local:', e.message);
    }
  }
  return localDb.getSettings();
}

// Unified Catalog helper
async function getCatalog() {
  if (supabaseDb.isConfigured()) {
    try {
      const cat = await supabaseDb.getCatalog();
      if (cat && cat.length) return cat;
    } catch (e) {
      console.warn('Supabase getCatalog failed, using local:', e.message);
    }
  }
  return localDb.getCatalog();
}

// Unified Products helper
async function getProducts(query = {}) {
  let list = [];
  if (supabaseDb.isConfigured()) {
    try {
      const prods = await supabaseDb.getProducts(query);
      if (prods && Array.isArray(prods)) list = [...prods];
    } catch (e) {
      console.warn('Supabase getProducts failed, using local:', e.message);
    }
  }

  // Also merge any localDb products that are not already in list by ID
  try {
    const localProds = await localDb.getProducts(query);
    if (localProds && localProds.length) {
      const existingIds = new Set(list.map(p => String(p.id)));
      for (const lp of localProds) {
        if (!existingIds.has(String(lp.id))) {
          list.push(lp);
        }
      }
    }
  } catch (e) {
    console.warn('LocalDb getProducts error:', e.message);
  }

  return list;
}

// ETA calculation
async function calculateEta(pin) {
  if (!/^[1-9]\d{5}$/.test(pin)) return null;
  const s = await getSettings();
  const origin = s.origin_pincode || '110001';
  let key = 'national';
  const remote = (s.remote_prefixes || '18,19,744,78,79').split(',').map(x => x.trim()).filter(Boolean);

  if (remote.some(p => pin.startsWith(p))) key = 'remote';
  else if (origin && pin.slice(0, 3) === origin.slice(0, 3)) key = 'local';
  else if (origin && pin[0] === origin[0]) key = 'regional';

  const z = await localDb.getDeliveryZone(key);
  return z ? { zone: key, label: z.label, min: z.min_days, max: z.max_days } : { zone: key, label: 'Standard Delivery', min: 2, max: 5 };
}

// ==========================================
// 1. PAGE ROUTES (Clean URLs)
// ==========================================

app.get(['/admin', '/admin.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get(['/explore', '/explore.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'explore.html'));
});

app.get(['/category', '/category.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'category.html'));
});

app.get(['/wishlist', '/wishlist.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'wishlist.html'));
});

app.get(['/consult', '/consult.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'consult.html'));
});

// ==========================================
// 2. PUBLIC STORE APIS
// ==========================================

app.get('/api/config', wrap(async (req, res) => {
  const s = await getSettings();
  res.json({
    shop: s.shop_name || 'Aashvi Hub',
    support_email: s.support_email || 'support@aashvihub.com',
    origin_pincode: s.origin_pincode || '110001',
    delivery_fee: Number(s.delivery_fee || 40),
    free_delivery_above: Number(s.free_delivery_above || 499),
    online_payment: false,
    database_mode: supabaseDb.isConfigured() ? 'supabase' : 'local'
  });
}));

app.get('/api/theme', wrap(async (req, res) => {
  const theme = await localDb.getActiveTheme();
  res.json({ key: theme.theme_key || 'default', name: theme.name || 'Aashvi Hub' });
}));

app.get('/api/catalog', wrap(async (req, res) => {
  const catalog = await getCatalog();
  res.json(catalog || []);
}));

app.get('/api/categories', wrap(async (req, res) => {
  const catalog = await getCatalog();
  res.json(catalog || []);
}));

app.get('/api/categories/:id', wrap(async (req, res) => {
  const catalog = await getCatalog();
  const cat = (catalog || []).find(c => String(c.id) === String(req.params.id));
  if (!cat) return res.status(404).json({ error: 'Category not found' });
  res.json(cat);
}));

app.get('/api/products', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const products = await getProducts(req.query);
  res.json(products || []);
}));

app.get('/api/products/:id', wrap(async (req, res) => {
  const p = await localDb.getProductById(req.params.id);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  res.json(p);
}));

app.get('/api/delivery/:pin', wrap(async (req, res) => {
  const eta = await calculateEta(req.params.pin);
  if (!eta) return res.status(400).json({ error: 'Invalid 6-digit pincode' });
  res.json(eta);
}));

app.post('/api/coupon', wrap(async (req, res) => {
  const code = String(req.body.code || '').toUpperCase().trim();
  const coupon = await localDb.getCoupon(code);
  if (!coupon) return res.status(404).json({ error: 'Invalid or expired coupon code' });
  const discount = Number(coupon.discount_percent || coupon.discount || coupon.discount_value || coupon.value || 0);
  const minOrder = Number(coupon.min_order || coupon.min_amount || coupon.min_order_amount || 0);
  res.json({
    code: coupon.code,
    description: coupon.description,
    discount_percent: discount,
    percent: discount,
    discount: discount,
    min_order: minOrder
  });
}));

function sanitizeSafeImageUrl(url, fallback = '') {
  const val = String(url || '').trim();
  if (!val) return fallback;
  if (val.startsWith('/')) return val;
  try {
    const parsed = new URL(val);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return val;
  } catch {}
  return fallback;
}

async function resolveProductById(id) {
  if (supabaseDb.isConfigured()) {
    try {
      const p = await supabaseDb.getProductById(id);
      if (p) return p;
    } catch (e) {}
  }
  const localProds = await localDb.getProducts({});
  return (localProds || []).find(p => String(p.id) === String(id)) || null;
}

function findVariantMatch(p, size, color, variantName) {
  const variants = Array.isArray(p.variants) && p.variants.length > 0
    ? p.variants
    : [{ size: p.unit || 'Standard', color: 'Default', name: p.unit || 'Standard', stock: Number(p.stock || 0), price: Number(p.price || 0) }];

  const tSize = String(size || '').trim().toLowerCase();
  const tColor = String(color || 'Default').trim().toLowerCase();
  const tVar = String(variantName || '').trim().toLowerCase();

  let matched = variants.find(v => {
    const vSize = String(v.size || (v.name && v.name.includes(' - ') ? v.name.split(' - ')[0] : v.name) || '').trim().toLowerCase();
    const vColor = String(v.color || (v.name && v.name.includes(' - ') ? v.name.split(' - ')[1] : 'Default')).trim().toLowerCase();
    if (tSize) {
      const colorOk = vColor === tColor || (tColor === 'default' && (!v.color || vColor === 'default'));
      return (vSize === tSize || String(v.name || '').trim().toLowerCase() === tSize) && colorOk;
    }
    return tVar && String(v.name || '').trim().toLowerCase() === tVar;
  });

  if (!matched && !tSize && !tVar && variants.length > 0) {
    matched = variants.find(v => Number(v.stock || 0) > 0) || variants[0];
  }
  return matched || null;
}

app.post('/api/orders', writeLimiter, wrap(async (req, res) => {
  const { customer, items, coupon, etaText } = req.body || {};
  const cleanName = String(customer?.name || '').trim();
  const cleanPhone = normalizePhone10(customer?.phone || '');
  const cleanAddr = String(customer?.address || '').trim();
  const cleanPin = String(customer?.pincode || '').trim();

  if (!cleanName || cleanPhone.length !== 10 || !cleanAddr || !/^[1-9]\d{5}$/.test(cleanPin)) {
    return res.status(400).json({ error: 'Valid name, 10-digit mobile number, address, and 6-digit pincode are required' });
  }
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
    return res.status(400).json({ error: 'Cart must contain between 1 and 50 items' });
  }

  // Strictly compute authoritative item prices, stock checks, and totals server-side
  const verifiedItems = [];
  let serverSubtotal = 0;

  for (const rawItem of items) {
    const qty = Number(rawItem?.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
      return res.status(400).json({ error: 'Item quantity must be an integer between 1 and 100' });
    }
    const p = await resolveProductById(rawItem?.id);
    if (!p) {
      return res.status(400).json({ error: `Product #${rawItem?.id} not found` });
    }
    const matchedVar = findVariantMatch(p, rawItem?.size, rawItem?.color, rawItem?.variant);
    if (!matchedVar || Number(matchedVar.stock || 0) < qty) {
      return res.status(400).json({ error: `Insufficient stock for "${p.name}" (${rawItem?.size || matchedVar?.name || 'selected option'})` });
    }
    const unitPrice = Number(matchedVar.price || p.price || 0);
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      return res.status(400).json({ error: `Invalid price configuration for "${p.name}"` });
    }
    serverSubtotal += unitPrice * qty;
    verifiedItems.push({
      id: p.id,
      qty,
      size: matchedVar.size || rawItem?.size || '',
      color: matchedVar.color || rawItem?.color || 'Default',
      variant: matchedVar.name || rawItem?.variant || p.unit || 'Standard',
      name: String(rawItem?.name || p.name).slice(0, 200),
      price: unitPrice
    });
  }

  serverSubtotal = Math.round(serverSubtotal * 100) / 100;

  // Validate coupon & minimum order strictly on server
  let serverDiscount = 0;
  let appliedCouponCode = null;
  if (coupon && String(coupon).trim()) {
    const cleanCode = String(coupon).toUpperCase().trim();
    let couponRec = null;
    if (supabaseDb.isConfigured()) {
      try { couponRec = await supabaseDb.getCoupon(cleanCode); } catch (e) {}
    }
    if (!couponRec) couponRec = await localDb.getCoupon(cleanCode);
    if (couponRec && couponRec.active !== false && couponRec.active !== 0) {
      const minOrd = Number(couponRec.min_order || couponRec.min_amount || 0);
      const pct = Number(couponRec.discount_percent || couponRec.discount || 0);
      if (serverSubtotal >= minOrd && pct > 0 && pct <= 95) {
        serverDiscount = Math.min(serverSubtotal, Math.round((serverSubtotal * pct) / 100));
        appliedCouponCode = couponRec.code;
      }
    }
  }

  // Recompute delivery fee strictly from server settings
  const s = await getSettings();
  const freeAbove = Number(s.free_delivery_above || 499);
  const configuredFee = Number(s.delivery_fee || 40);
  const serverDeliveryFee = (!serverSubtotal || (freeAbove > 0 && (serverSubtotal - serverDiscount) >= freeAbove)) ? 0 : configuredFee;
  const serverTotal = Math.max(0, Math.round((serverSubtotal - serverDiscount + serverDeliveryFee) * 100) / 100);

  const deliveryPin = String(crypto.randomInt(1000, 10000));
  const payMethod = 'COD';
  const payStatus = 'Pending';
  const safeCustomer = { name: cleanName, phone: cleanPhone, address: cleanAddr, pincode: cleanPin };
  const etaInfo = await calculateEta(cleanPin);
  const safeEtaText = etaInfo ? `${etaInfo.min}-${etaInfo.max} business days (${etaInfo.label})` : String(etaText || '2-4 business days').slice(0, 100);

  let order = null;
  if (supabaseDb.isConfigured()) {
    try {
      order = await supabaseDb.createOrder({
        customer: safeCustomer,
        items: verifiedItems,
        subtotal: serverSubtotal,
        discount: serverDiscount,
        delivery_fee: serverDeliveryFee,
        total: serverTotal,
        coupon: appliedCouponCode,
        method: payMethod,
        etaText: safeEtaText,
        deliveryPin
      });
    } catch (e) {
      console.warn('[Supabase] createOrder error, falling back to localDb:', e.message);
    }
  }

  const localOrder = await localDb.createOrder({
    customer: safeCustomer,
    items: verifiedItems,
    subtotal: serverSubtotal,
    discount: serverDiscount,
    delivery_fee: serverDeliveryFee,
    total: serverTotal,
    coupon: appliedCouponCode,
    method: payMethod,
    etaText: safeEtaText,
    razorpayOrderId: null,
    deliveryPin
  });

  const finalOrder = order || localOrder;
  finalOrder.delivery_pin = deliveryPin;
  finalOrder.order_status = 'Placed';
  finalOrder.payment_status = payStatus;
  finalOrder.payment_method = payMethod;

  for (const item of verifiedItems) {
    if (supabaseDb.isConfigured()) {
      supabaseDb.deductProductStock(item.id, item.qty, item.variant, item.color, item.size).catch(e => console.warn('Supabase stock deduction warn:', e.message));
    }
    try {
      localDb.deductProductStock(item.id, item.qty, item.variant, item.color, item.size);
    } catch (e) {
      console.warn('LocalDB stock deduction warn:', e.message);
    }
  }

  res.json({
    success: true,
    order_id: finalOrder.id,
    total: finalOrder.total,
    subtotal: finalOrder.subtotal,
    discount: finalOrder.discount,
    delivery_fee: finalOrder.delivery_fee,
    payment_status: finalOrder.payment_status,
    payment_method: finalOrder.payment_method,
    order_status: finalOrder.order_status,
    delivery_pin: finalOrder.delivery_pin,
    eta: etaInfo ? { min: etaInfo.min, max: etaInfo.max, label: etaInfo.label } : null,
    eta_text: finalOrder.eta_text,
    order: finalOrder
  });
}));

// Secure Order Tracking: requires Order ID + registered Phone OR authenticated customerToken
app.all(['/api/track', '/api/track/:q'], trackLimiter, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const auth = getOptionalAuth(req);
  const qCode = String(req.params.q || req.body?.code || req.query?.code || '').trim();
  const qPhone = normalizePhone10(req.body?.phone || req.query?.phone || (auth && auth.role === 'customer' ? auth.phone : ''));

  if (!qCode || qPhone.length !== 10) {
    return res.status(400).json({ error: 'Both Order ID and registered 10-digit mobile number are required' });
  }

  let results = [];
  if (supabaseDb.isConfigured()) {
    try {
      results = await supabaseDb.findOrdersByQuery(qCode, qPhone);
    } catch (e) {
      console.warn('[Supabase] track error, using localDb:', e.message);
    }
  }
  if (!results || results.length === 0) {
    results = await localDb.findOrdersByQuery(qCode, qPhone);
  }

  // Mask street address on public tracking responses (authenticated customer gets own orders cleanly in My Account)
  const sanitized = (results || []).map(o => ({
    id: o.id,
    order_status: o.order_status || o.status || 'Placed',
    status: o.status || 'Placed',
    payment_method: o.payment_method || 'COD',
    payment_status: o.payment_status || 'Pending',
    total: o.total,
    eta_text: o.eta_text || '2-5 business days',
    pincode: o.pincode,
    delivery_pin: o.delivery_pin,
    created_at: o.created_at,
    itemsList: o.itemsList || []
  }));
  res.json(sanitized);
}));

// ==========================================
// 3. ADMIN AUTHENTICATION & MANAGEMENT
// ==========================================

// Admin Login
app.post('/api/admin/login', authLimiter, wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const u = String(username || '').trim();
  const p = String(password || '');

  if (!u || !p) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  let authenticated = false;
  let adminObj = null;

  // 1. Check default credentials from env if explicitly configured
  if (ADMIN_USER && ADMIN_PASSWORD && u.toLowerCase() === ADMIN_USER.toLowerCase() && p === ADMIN_PASSWORD) {
    authenticated = true;
    adminObj = { id: 1, username: ADMIN_USER, name: 'Admin' };
  }

  // 2. Check local database (strictly bcrypt compare, never plaintext)
  if (!authenticated) {
    const localAdmin = await localDb.getAdminByUsername(u);
    if (localAdmin && localAdmin.password_hash) {
      let isMatch = false;
      try { isMatch = bcrypt.compareSync(p, localAdmin.password_hash); } catch {}
      if (isMatch) {
        authenticated = true;
        adminObj = { id: localAdmin.id, username: localAdmin.username, name: localAdmin.name || 'Admin' };
      }
    }
  }

  // 3. Check Supabase if configured (strictly bcrypt compare)
  if (!authenticated && supabaseDb.isConfigured()) {
    try {
      const sbAdmin = await supabaseDb.getAdminByUsername(u);
      if (sbAdmin && sbAdmin.password_hash) {
        let isMatch = false;
        try { isMatch = bcrypt.compareSync(p, sbAdmin.password_hash); } catch {}
        if (isMatch) {
          authenticated = true;
          adminObj = { id: sbAdmin.id, username: sbAdmin.username, name: sbAdmin.name || 'Admin' };
        }
      }
    } catch (e) {
      console.warn('Supabase admin check error:', e.message);
    }
  }

  if (!authenticated) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  const token = jwt.sign({ id: adminObj.id, username: adminObj.username, role: 'admin' }, JWT_SECRET, { expiresIn: '12h' });
  res.json({
    success: true,
    message: 'Login successful',
    token,
    admin: adminObj
  });
}));

// Admin Signup (Restricted to existing authenticated Admin only!)
app.post('/api/admin/signup', authLimiter, requireAdmin, wrap(async (req, res) => {
  const { username, password, name, phone } = req.body || {};
  const u = String(username || '').trim().toLowerCase();
  const p = String(password || '');

  if (!u || !p) {
    return res.status(400).json({ error: 'Username and password are required' });
  }
  if (p.length < 8) {
    return res.status(400).json({ error: 'Admin password must be at least 8 characters' });
  }

  const existing = await localDb.getAdminByUsername(u);
  if (existing) {
    return res.status(400).json({ error: 'Username is already registered' });
  }

  const hash = bcrypt.hashSync(p, 10);
  const nextId = (localDb.data.admins.reduce((max, a) => Math.max(max, a.id || 0), 0)) + 1;
  const newAdmin = { id: nextId, username: u, password_hash: hash, name: name || u, phone: phone || '' };
  localDb.data.admins.push(newAdmin);
  localDb.save();

  if (supabaseDb.isConfigured()) {
    try { await supabaseDb.createAdmin(u, hash); } catch (e) { }
  }

  const token = jwt.sign({ id: newAdmin.id, username: newAdmin.username, role: 'admin' }, JWT_SECRET, { expiresIn: '12h' });
  res.json({ success: true, message: 'Admin account created successfully', token, admin: { id: newAdmin.id, username: newAdmin.username } });
}));

// Admin Token Verification Middleware
function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Authorization header required' });
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (decoded.role !== 'admin') {
      return res.status(403).json({ error: 'Admin privileges required' });
    }
    req.admin = decoded;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
  }
}

// Consultant Token Verification Middleware
function requireConsultant(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Consultant authorization required' });
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (decoded.role !== 'consultant') {
      return res.status(403).json({ error: 'Consultant access required' });
    }
    req.consultant = decoded;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired consultant session. Please log in again.' });
  }
}

// Customer Token Verification Middleware (invalidates old tokens after password reset)
function requireCustomer(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Customer login required' });
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (decoded.role !== 'customer') {
      return res.status(403).json({ error: 'Customer account access required' });
    }
    (async () => {
      try {
        let user = null;
        if (localDb.findUserById && decoded.id) user = await localDb.findUserById(decoded.id);
        if (!user && decoded.phone) user = await localDb.findUserByPhoneOrEmail(decoded.phone);
        if (user && decoded.pv !== undefined && Number(user.password_version || 0) !== Number(decoded.pv || 0)) {
          if (!res.headersSent) res.status(401).json({ error: 'Session expired. Please sign in again.' });
          return;
        }
      } catch (_) { /* fail-open on lookup error, token signature is still valid */ }
      if (!res.headersSent) { req.customer = decoded; next(); }
    })();
  } catch (e) {
    return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }
}

function getOptionalAuth(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return null;
  try {
    return jwt.verify(authHeader.replace(/^Bearer\s+/i, '').trim(), JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
}

// Current Admin Info
app.get('/api/admin/me', requireAdmin, wrap(async (req, res) => {
  res.json({ admin: req.admin });
}));

// Admin Orders
app.get('/api/admin/orders', requireAdmin, wrap(async (req, res) => {
  let orders = [];
  if (supabaseDb.isConfigured()) {
    try {
      orders = await supabaseDb.getOrders();
    } catch (e) {
      console.warn('[Supabase] getOrders error, using localDb:', e.message);
    }
  }
  if (!orders || orders.length === 0) {
    orders = await localDb.getTable('orders');
  }
  res.json(orders || []);
}));

// Admin Update Order Status
app.patch('/api/admin/orders/:id', requireAdmin, wrap(async (req, res) => {
  const { status, order_status, payment_status } = req.body;
  const newStatus = order_status || status;
  const orderId = Number(req.params.id);

  if (supabaseDb.isConfigured()) {
    try {
      await supabaseDb.updateOrderStatus(orderId, newStatus, payment_status);
    } catch (e) {
      console.warn('[Supabase] updateOrderStatus warning:', e.message);
    }
  }

  const order = localDb.data.orders.find(o => o.id === orderId);
  if (order) {
    if (newStatus) {
      order.status = newStatus;
      order.order_status = newStatus;
    }
    if (payment_status) order.payment_status = payment_status;
    localDb.save();
  }

  res.json({ success: true, order: order || { id: orderId, status: newStatus, payment_status } });
}));

// Admin Verify Delivery PIN
app.post('/api/admin/orders/:id/verify-pin', pinVerifyLimiter, requireAdmin, wrap(async (req, res) => {
  const { pin } = req.body;
  const orderId = Number(req.params.id);
  const enteredPin = String(pin || '').trim();

  if (!enteredPin || enteredPin.length !== 4) {
    return res.status(400).json({ error: 'Please enter a valid 4-digit Delivery PIN' });
  }

  let verified = false;
  let orderData = null;

  // Check Supabase if configured
  if (supabaseDb.isConfigured()) {
    try {
      const sbResult = await supabaseDb.verifyDeliveryPin(orderId, enteredPin);
      if (sbResult.success) {
        verified = true;
        orderData = sbResult.order;
      }
    } catch (e) {
      console.warn('[Supabase] verifyDeliveryPin error, checking localDb:', e.message);
    }
  }

  // Check / sync with localDb
  const localOrder = localDb.data.orders.find(o => o.id === orderId);
  if (localOrder) {
    if (String(localOrder.delivery_pin).trim() === enteredPin) {
      localOrder.status = 'Delivered';
      localOrder.order_status = 'Delivered';
      localOrder.payment_status = 'Paid';
      localDb.save();
      verified = true;
      orderData = localOrder;
    }
  }

  if (!verified) {
    return res.status(400).json({ error: 'Incorrect Delivery PIN! Please enter the 4-digit PIN provided by the customer.' });
  }

  res.json({
    success: true,
    message: '✓ Delivery PIN verified! Order marked as Delivered and Payment marked as Paid.',
    order: orderData
  });
}));

// Admin Offers & Coupons CRUD
app.get('/api/admin/offers', requireAdmin, wrap(async (req, res) => {
  let offers = [];
  if (supabaseDb.isConfigured()) {
    try { offers = await supabaseDb.getOffers(); } catch (e) {}
  }
  if (!offers || offers.length === 0) {
    offers = await localDb.getOffers();
  }
  res.json(offers || []);
}));

app.post('/api/admin/offers', requireAdmin, wrap(async (req, res) => {
  const { code, description, discount_percent, min_order } = req.body;
  if (!code || !discount_percent) {
    return res.status(400).json({ error: 'Coupon code and discount percent are required' });
  }

  const newOffer = {
    code: String(code).toUpperCase().trim(),
    description: String(description || '').trim(),
    discount_percent: Number(discount_percent),
    min_order: Number(min_order || 0),
    active: 1
  };

  if (supabaseDb.isConfigured()) {
    try { await supabaseDb.createOffer(newOffer); } catch (e) {}
  }
  const saved = await localDb.createOffer(newOffer);

  res.json({ success: true, offer: saved });
}));

app.delete('/api/admin/offers/:id', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (supabaseDb.isConfigured()) {
    try { await supabaseDb.deleteOffer(id); } catch (e) {}
  }
  await localDb.deleteOffer(id);
  res.json({ success: true, message: 'Offer deleted successfully' });
}));

// Admin Themes Management
app.get('/api/admin/themes', requireAdmin, wrap(async (req, res) => {
  const s = await getSettings();
  const currentTheme = s.theme_mode || 'default';
  const themes = [
    { key: 'default', name: 'Default Store Theme', desc: 'Clean, modern standard storefront', icon: '🛍️' },
    { key: 'diwali', name: 'Diwali Festive Grand Sale', desc: 'Gold & festive lights theme with cracker effects', icon: '🪔' },
    { key: 'eid', name: 'Eid Mubarak Festival', desc: 'Crescent moon & festive stars theme', icon: '🌙' },
    { key: 'holi', name: 'Holi Colors Celebration', desc: 'Vibrant multi-color festive theme', icon: '🎨' },
    { key: 'navratri', name: 'Shubh Navratri Festival', desc: 'Pure traditional fasting & festive theme', icon: '🌸' },
    { key: 'christmas', name: 'Christmas & Year-End Sale', desc: 'Snow & holiday winter theme', icon: '🎄' },
    { key: 'independence', name: 'Independence Day Special', desc: 'Proudly Indian tricolor celebration', icon: '🇮🇳' },
    { key: 'newyear', name: 'Happy New Year 2027', desc: 'Confetti & fresh beginnings mega sale', icon: '✨' }
  ];

  res.json({ currentTheme, themes });
}));

app.post('/api/admin/theme', requireAdmin, wrap(async (req, res) => {
  const { theme_key } = req.body;
  if (!theme_key) return res.status(400).json({ error: 'theme_key is required' });

  await localDb.setSetting('theme_mode', theme_key);
  if (supabaseDb.isConfigured()) {
    try { await supabaseDb.setTheme(theme_key); } catch (e) {}
  }

  res.json({ success: true, message: `Theme switched to '${theme_key}'! Website updated in real-time.`, activeTheme: theme_key });
}));

// Admin Products CRUD
app.get(['/api/admin/products', '/api/products/all'], requireAdmin, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const prods = await getProducts();
  res.json(prods || []);
}));

function buildSafeProductPayload(body = {}) {
  const safe = {};
  if (body.name !== undefined) safe.name = String(body.name).trim().slice(0, 250);
  if (body.category_id !== undefined && body.category_id !== null && body.category_id !== '') safe.category_id = Number(body.category_id);
  if (body.subcategory_id !== undefined && body.subcategory_id !== null && body.subcategory_id !== '') safe.subcategory_id = Number(body.subcategory_id);
  if (body.category !== undefined) safe.category = String(body.category).trim().slice(0, 150);
  if (body.subcategory !== undefined) safe.subcategory = String(body.subcategory).trim().slice(0, 150);
  if (body.description !== undefined) safe.description = String(body.description).trim().slice(0, 2000);
  if (body.details !== undefined) safe.details = String(body.details).trim().slice(0, 5000);
  if (body.unit !== undefined) safe.unit = String(body.unit).trim().slice(0, 100);
  if (body.image !== undefined) safe.image = sanitizeSafeImageUrl(body.image, 'https://images.unsplash.com/photo-1549007994-cb92caebd54b?auto=format&fit=crop&w=500&q=80');
  if (body.price !== undefined) safe.price = Math.max(0, Number(body.price));
  if (body.mrp !== undefined) safe.mrp = Math.max(0, Number(body.mrp));
  if (body.stock !== undefined) safe.stock = Math.max(0, parseInt(body.stock, 10) || 0);
  if (Array.isArray(body.colors)) safe.colors = body.colors.map(c => String(c).trim().slice(0, 50)).filter(Boolean);
  if (Array.isArray(body.sizes)) safe.sizes = body.sizes.map(s => String(s).trim().slice(0, 50)).filter(Boolean);
  if (Array.isArray(body.variants)) {
    safe.variants = body.variants.map(v => ({
      size: String(v.size || v.name || 'Standard').trim().slice(0, 50),
      color: String(v.color || 'Default').trim().slice(0, 50),
      name: String(v.name || v.size || 'Standard').trim().slice(0, 100),
      stock: Math.max(0, parseInt(v.stock, 10) || 0),
      ...(v.price !== undefined && Number(v.price) > 0 ? { price: Number(v.price) } : {})
    }));
  }
  return safe;
}

app.post(['/api/admin/products', '/api/products'], requireAdmin, wrap(async (req, res) => {
  const prodData = buildSafeProductPayload(req.body);
  const { name, subcategory_id, price, mrp, stock, image, description, details } = prodData;
  if (!name || !price || price <= 0) return res.status(400).json({ error: 'Valid product name and positive price are required' });

  let sbCreated = null;
  let sbError = null;
  if (supabaseDb.isConfigured()) {
    try {
      sbCreated = await supabaseDb.addProduct(prodData);
    } catch (e) {
      sbError = e.message;
      console.warn('Supabase addProduct warning:', e.message);
    }
  }

  const nextId = (localDb.data.products.reduce((max, p) => Math.max(max, p.id || 0), 0)) + 1;
  const newProduct = {
    id: sbCreated?.id || nextId,
    category_id: prodData.category_id || null,
    subcategory_id: Number(subcategory_id) || 1,
    category: prodData.category || '',
    subcategory: prodData.subcategory || '',
    name: String(name).trim(),
    description: String(description || '').trim(),
    details: String(details || '').trim(),
    image: String(image || 'https://images.unsplash.com/photo-1549007994-cb92caebd54b?auto=format&fit=crop&w=500&q=80').trim(),
    mrp: Number(mrp || price),
    price: Number(price),
    unit: req.body.unit || '1 unit',
    stock: Number(stock ?? (prodData.variants ? prodData.variants.reduce((s, v) => s + (Number(v.stock) || 0), 0) : 50)),
    variants: prodData.variants || [],
    colors: prodData.colors || [],
    sizes: prodData.sizes || [],
    is_available: 1
  };
  localDb.data.products.unshift(newProduct);
  localDb.save();

  if (sbError && !sbCreated) {
    return res.json({ 
      success: true, 
      product: newProduct, 
      warning: `Saved to local store. Supabase alert: ${sbError}` 
    });
  }

  res.json({ success: true, product: sbCreated || newProduct });
}));

app.put(['/api/admin/products/:id', '/api/products/:id'], requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const prodData = buildSafeProductPayload(req.body);

  let updatedSb = null;
  let sbError = null;
  if (supabaseDb.isConfigured()) {
    try {
      updatedSb = await supabaseDb.updateProduct(id, prodData);
    } catch (e) {
      sbError = e.message;
      console.warn('Supabase updateProduct warning:', e.message);
    }
  }

  const p = localDb.data.products.find(x => x.id === id);
  if (p) {
    if (prodData.name) p.name = String(prodData.name).trim();
    if (prodData.price !== undefined) p.price = Number(prodData.price);
    if (prodData.mrp !== undefined) p.mrp = Number(prodData.mrp);
    if (prodData.category_id) p.category_id = Number(prodData.category_id);
    if (prodData.subcategory_id) p.subcategory_id = Number(prodData.subcategory_id);
    if (prodData.unit) p.unit = String(prodData.unit).trim();
    if (prodData.image) p.image = String(prodData.image).trim();
    if (prodData.description !== undefined) p.description = String(prodData.description).trim();
    if (Array.isArray(prodData.variants)) {
      p.variants = prodData.variants;
      p.stock = prodData.variants.reduce((s, v) => s + (Number(v.stock) || 0), 0);
      p.is_available = p.stock > 0 ? 1 : 0;
    }
    if (Array.isArray(prodData.colors)) p.colors = prodData.colors;
    if (Array.isArray(prodData.sizes)) p.sizes = prodData.sizes;
    if (prodData.category) p.category = prodData.category;
    if (prodData.subcategory) p.subcategory = prodData.subcategory; else if (prodData.stock !== undefined) {
      p.stock = Number(prodData.stock);
      p.is_available = p.stock > 0 ? 1 : 0;
    }
    localDb.save();
  }

  res.json({ success: true, product: updatedSb || p || { id, ...prodData }, ...(sbError ? { warning: sbError } : {}) });
}));

app.delete(['/api/admin/products/:id', '/api/products/:id'], requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (supabaseDb.isConfigured()) {
    try { await supabaseDb.deleteProduct(id); } catch(e) {}
  }
  localDb.data.products = localDb.data.products.filter(x => x.id !== id);
  localDb.save();
  res.json({ success: true, message: 'Product deleted' });
}));

// Admin Categories CRUD
app.get('/api/admin/categories', requireAdmin, wrap(async (req, res) => {
  res.json(localDb.data.categories || []);
}));

app.post('/api/admin/categories', requireAdmin, wrap(async (req, res) => {
  const { name, icon } = req.body;
  if (!name) return res.status(400).json({ error: 'Category name is required' });
  const nextId = (localDb.data.categories.reduce((max, c) => Math.max(max, c.id || 0), 0)) + 1;
  const newCat = {
    id: nextId,
    name: String(name).trim(),
    icon: icon || '🛍️',
    sort_order: nextId,
    is_available: 1
  };
  localDb.data.categories.push(newCat);
  localDb.save();
  res.json({ success: true, category: newCat });
}));

// Admin Settings
app.get('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  const s = await getSettings();
  res.json(s || {});
}));

const ALLOWED_SETTING_KEYS = new Set([
  'shop_name', 'origin_pincode', 'delivery_fee', 'free_delivery_above',
  'remote_prefixes', 'theme_mode', 'support_email', 'shop_address',
  'owner_phone', 'consultancy_ug_fee', 'consultancy_pg_fee',
  'consultancy_tourist_fee', 'consultancy_inquiry_email', 'consultancy_upi_id'
]);

app.post('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  const settingsObj = req.body || {};
  for (const [k, v] of Object.entries(settingsObj)) {
    if (!ALLOWED_SETTING_KEYS.has(k)) continue;
    await localDb.setSetting(k, String(v ?? '').slice(0, 500));
    if (supabaseDb.isConfigured()) {
      try { await supabaseDb.setSetting(k, String(v ?? '').slice(0, 500)); } catch (e) {}
    }
  }
  res.json({ success: true, message: 'Settings saved successfully' });
}));

// ==========================================
// 4. CUSTOMER AUTHENTICATION & MY ACCOUNT (Persistent Supabase "users")
// ==========================================

// --- Secure Signup (Email OTP + Phone OTP verification before account activation) ---
app.post('/api/auth/signup/request-otp', otpLimiter, wrap(async (req, res) => {
  const { name, email, phone, password } = req.body || {};
  const cleanName = String(name || '').trim().slice(0, 150);
  const cleanPhone = normalizePhone10(phone || '');
  const cleanEmail = normalizeEmail(email);
  const pass = String(password || '');

  if (!cleanName || cleanPhone.length !== 10 || !cleanEmail || !pass) {
    return res.status(400).json({ error: 'Full Name, 10-digit Phone Number, Email, and Password are required.' });
  }
  if (!isValidEmail(cleanEmail)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (pass.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

  let existing = null;
  if (supabaseDb.isConfigured() && supabaseDb.findUserByPhoneOrEmail) {
    try { existing = await supabaseDb.findUserByPhoneOrEmail(cleanPhone) || await supabaseDb.findUserByPhoneOrEmail(cleanEmail); } catch (e) {}
  }
  if (!existing && localDb.findUserByPhoneOrEmail) {
    existing = await localDb.findUserByPhoneOrEmail(cleanPhone) || await localDb.findUserByPhoneOrEmail(cleanEmail);
  }
  if (existing) return res.status(400).json({ error: 'An account with this phone number or email already exists. Please login.' });

  const password_hash = bcrypt.hashSync(pass, 10);
  const signup_session_id = createSignupSession({ name: cleanName, phone: cleanPhone, email: cleanEmail, password_hash });

  const emailRes = await createAndDispatchOtp({ purpose: 'signup_verify', channel: 'email', target: cleanEmail, meta: { signup_session_id } });
  const phoneRes = await createAndDispatchOtp({ purpose: 'signup_verify', channel: 'phone', target: cleanPhone, meta: { signup_session_id } });

  res.json({
    success: true,
    signup_session_id,
    message: 'OTP sent to your email and phone. Verify both to activate your account.',
    email: { masked: maskEmail(cleanEmail), ...emailRes.delivery, expires_in_sec: emailRes.expires_in_sec },
    phone: { masked: maskPhone(cleanPhone), ...phoneRes.delivery, expires_in_sec: phoneRes.expires_in_sec }
  });
}));

app.post('/api/auth/signup/verify-email-otp', otpVerifyLimiter, wrap(async (req, res) => {
  const { signup_session_id, otp } = req.body || {};
  const session = getSignupSession(signup_session_id);
  if (!session) return res.status(400).json({ error: 'Signup session expired or invalid. Please start signup again.' });
  const result = await verifyOtpRecord({ purpose: 'signup_verify', channel: 'email', target: session.email, code: String(otp || '').trim() });
  if (!result.ok) return res.status(400).json({ error: result.reason });
  const updated = updateSignupSession(signup_session_id, { emailVerified: true });
  res.json({ success: true, emailVerified: true, phoneVerified: !!updated.phoneVerified, message: 'Email verified successfully.' });
}));

app.post('/api/auth/signup/verify-phone-otp', otpVerifyLimiter, wrap(async (req, res) => {
  const { signup_session_id, otp } = req.body || {};
  const session = getSignupSession(signup_session_id);
  if (!session) return res.status(400).json({ error: 'Signup session expired or invalid. Please start signup again.' });
  const result = await verifyOtpRecord({ purpose: 'signup_verify', channel: 'phone', target: session.phone, code: String(otp || '').trim() });
  if (!result.ok) return res.status(400).json({ error: result.reason });
  const updated = updateSignupSession(signup_session_id, { phoneVerified: true });
  res.json({ success: true, emailVerified: !!updated.emailVerified, phoneVerified: true, message: 'Phone number verified successfully.' });
}));

app.post('/api/auth/signup/resend-otp', otpLimiter, wrap(async (req, res) => {
  const { signup_session_id, channel } = req.body || {};
  const session = getSignupSession(signup_session_id);
  if (!session) return res.status(400).json({ error: 'Signup session expired or invalid. Please start signup again.' });
  if (channel !== 'email' && channel !== 'phone') return res.status(400).json({ error: 'Invalid OTP channel.' });
  const target = channel === 'email' ? session.email : session.phone;
  const out = await createAndDispatchOtp({ purpose: 'signup_verify', channel, target, meta: { signup_session_id, resend: true } });
  res.json({ success: true, channel, masked: channel === 'email' ? maskEmail(target) : maskPhone(target), ...out.delivery, expires_in_sec: out.expires_in_sec, message: 'A new OTP has been sent.' });
}));

app.post('/api/auth/signup/complete', authLimiter, wrap(async (req, res) => {
  const { signup_session_id } = req.body || {};
  const session = getSignupSession(signup_session_id);
  if (!session) return res.status(400).json({ error: 'Signup session expired or invalid. Please start signup again.' });
  if (!session.emailVerified || !session.phoneVerified) {
    return res.status(400).json({ error: 'Please verify both Email OTP and Phone OTP before creating the account.' });
  }

  // Re-check duplicates (race safety)
  let existing = null;
  if (supabaseDb.isConfigured() && supabaseDb.findUserByPhoneOrEmail) {
    try { existing = await supabaseDb.findUserByPhoneOrEmail(session.phone) || await supabaseDb.findUserByPhoneOrEmail(session.email); } catch (e) {}
  }
  if (!existing && localDb.findUserByPhoneOrEmail) {
    existing = await localDb.findUserByPhoneOrEmail(session.phone) || await localDb.findUserByPhoneOrEmail(session.email);
  }
  if (existing) { deleteSignupSession(signup_session_id); return res.status(400).json({ error: 'An account with this phone or email already exists. Please login.' }); }

  let savedUser = null;
  if (supabaseDb.isConfigured() && supabaseDb.createUser) {
    try {
      savedUser = await supabaseDb.createUser({ name: session.name, phone: session.phone, email: session.email, password_hash: session.password_hash, is_email_verified: true, is_phone_verified: true, password_version: 0 });
    } catch (e) { console.warn('[Supabase] createUser warning:', e.message); }
  }
  const localUser = await localDb.createUser({ name: session.name, phone: session.phone, email: session.email, password_hash: session.password_hash, is_email_verified: true, is_phone_verified: true, password_version: 0 });
  const user = savedUser || localUser;
  // Ensure local copy exists with verified flags even if supabase created it
  if (savedUser && localDb.upsertVerifiedUser) {
    await localDb.upsertVerifiedUser({ ...user, password_hash: session.password_hash, is_email_verified: true, is_phone_verified: true, password_version: 0 });
  }

  deleteSignupSession(signup_session_id);
  const token = jwt.sign(customerTokenPayload(user), JWT_SECRET, { expiresIn: '7d' });
  res.json({ success: true, token, user: { id: user.id, name: user.name, phone: user.phone, email: user.email || session.email } });
}));

// Legacy direct signup endpoint (kept as safe fallback; enforces verification via new flow)
app.post('/api/auth/signup', authLimiter, wrap(async (req, res) => {
  return res.status(400).json({ error: 'Please complete Email & Phone OTP verification to create your account.', code: 'OTP_VERIFICATION_REQUIRED' });
}));

// --- Customer Login ---
app.post('/api/auth/login', authLimiter, wrap(async (req, res) => {
  const { phone, password } = req.body || {};
  const cleanIdentifier = String(phone || '').trim();
  const cleanDigits = cleanIdentifier.replace(/\D/g, '').slice(-10);
  if (!cleanIdentifier || !password) {
    return res.status(400).json({ error: 'Phone number and password are required' });
  }

  let user = null;
  if (supabaseDb.isConfigured() && supabaseDb.findUserByPhoneOrEmail) {
    try {
      user = await supabaseDb.findUserByPhoneOrEmail(cleanDigits || cleanIdentifier);
      if (!user && cleanDigits && cleanDigits !== cleanIdentifier) user = await supabaseDb.findUserByPhoneOrEmail(cleanIdentifier);
    } catch (e) { console.warn('[Supabase] customer login error, checking localDb:', e.message); }
  }
  if (!user) {
    user = await localDb.findUserByPhoneOrEmail(cleanDigits || cleanIdentifier) ||
           (cleanDigits && cleanDigits !== cleanIdentifier ? await localDb.findUserByPhoneOrEmail(cleanIdentifier) : null);
  }

  if (!user || !user.password_hash || !verifyPassword(String(password), user.password_hash)) {
    return res.status(401).json({ error: 'Invalid phone number or password' });
  }
  // Migrate legacy plaintext password to bcrypt hash on successful login
  if (!isBcryptHash(user.password_hash)) {
    try { const newHash = bcrypt.hashSync(String(password), 10); await persistPasswordHashEverywhere(user.id, user.phone, newHash); user.password_hash = newHash; } catch (e) {}
  }

  const token = jwt.sign(customerTokenPayload(user), JWT_SECRET, { expiresIn: '7d' });
  res.json({ success: true, token, user: { id: user.id, name: user.name, phone: user.phone, email: user.email || '' } });
}));

// --- Customer Forgot / Reset Password (storefront only; no admin/consult routes) ---
app.post('/api/auth/forgot-password/request-otp', otpLimiter, wrap(async (req, res) => {
  const identifier = String(req.body?.identifier || '').trim();
  if (!identifier) return res.status(400).json({ error: 'Enter your registered Email or Phone Number.' });
  const cleanPhone = normalizePhone10(identifier);
  const cleanEmail = normalizeEmail(identifier);
  const isEmail = identifier.includes('@');
  let user = null;
  if (isEmail) {
    if (!isValidEmail(cleanEmail)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    if (supabaseDb.isConfigured() && supabaseDb.findUserByPhoneOrEmail) { try { user = await supabaseDb.findUserByPhoneOrEmail(cleanEmail); } catch(e){} }
    if (!user) user = await localDb.findUserByPhoneOrEmail(cleanEmail);
  } else {
    if (cleanPhone.length !== 10) return res.status(400).json({ error: 'Enter a valid 10-digit phone number or email address.' });
    if (supabaseDb.isConfigured() && supabaseDb.findUserByPhoneOrEmail) { try { user = await supabaseDb.findUserByPhoneOrEmail(cleanPhone); } catch(e){} }
    if (!user) user = await localDb.findUserByPhoneOrEmail(cleanPhone);
  }
  // Always respond generically to avoid account enumeration, but only send when user exists
  const channel = isEmail ? 'email' : 'phone';
  const target = isEmail ? cleanEmail : cleanPhone;
  let delivery = { delivered: false, dev: false, channel, message: 'If an account exists, an OTP has been sent.' };
  if (user) {
    const out = await createAndDispatchOtp({ purpose: 'reset_password', channel, target, meta: { user_id: user.id } });
    delivery = { ...out.delivery, expires_in_sec: out.expires_in_sec };
  } else {
    console.log('[ForgotPassword] no account for', channel, target);
  }
  res.json({ success: true, channel, masked: channel === 'email' ? maskEmail(target) : maskPhone(target), ...delivery, message: 'If an account exists for this ' + (channel === 'email' ? 'email' : 'phone number') + ', a 6-digit OTP has been sent.' });
}));

app.post('/api/auth/forgot-password/verify-otp', otpVerifyLimiter, wrap(async (req, res) => {
  const identifier = String(req.body?.identifier || '').trim();
  const otp = String(req.body?.otp || '').trim();
  const isEmail = identifier.includes('@');
  const channel = isEmail ? 'email' : 'phone';
  const target = isEmail ? normalizeEmail(identifier) : normalizePhone10(identifier);
  if ((isEmail && !isValidEmail(target)) || (!isEmail && target.length !== 10)) return res.status(400).json({ error: 'Invalid identifier.' });
  if (!/^d{6}$/.test(otp)) return res.status(400).json({ error: 'Enter the 6-digit OTP.' });

  const result = await verifyOtpRecord({ purpose: 'reset_password', channel, target, code: otp });
  if (!result.ok) return res.status(400).json({ error: result.reason });

  // Find user and issue a short-lived reset token
  let user = null;
  if (supabaseDb.isConfigured() && supabaseDb.findUserByPhoneOrEmail) { try { user = await supabaseDb.findUserByPhoneOrEmail(target); } catch(e){} }
  if (!user) user = await localDb.findUserByPhoneOrEmail(target);
  if (!user) return res.status(400).json({ error: 'Account not found. Please sign up.' });

  const resetToken = jwt.sign({ id: user.id, phone: user.phone, role: 'customer_reset', pv: Number(user.password_version || 0) }, JWT_SECRET, { expiresIn: '10m' });
  res.json({ success: true, reset_token: resetToken, message: 'OTP verified. You can now set a new password.' });
}));

app.post('/api/auth/forgot-password/reset', authLimiter, wrap(async (req, res) => {
  const resetToken = String(req.body?.reset_token || '').trim();
  const newPassword = String(req.body?.new_password || '');
  if (!resetToken) return res.status(400).json({ error: 'Reset session missing or expired. Please verify OTP again.' });
  if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });

  let decoded;
  try { decoded = jwt.verify(resetToken, JWT_SECRET, { algorithms: ['HS256'] }); }
  catch (e) { return res.status(400).json({ error: 'Reset session expired or invalid. Please request a new OTP.' }); }
  if (!decoded || decoded.role !== 'customer_reset' || !decoded.id) {
    return res.status(400).json({ error: 'Invalid reset session.' });
  }

  // Load user to validate token is still current
  let user = null;
  if (supabaseDb.isConfigured() && supabaseDb.findUserById) { try { user = await supabaseDb.findUserById(decoded.id); } catch(e){} }
  if (!user && localDb.findUserById) user = await localDb.findUserById(decoded.id);
  if (!user && supabaseDb.isConfigured() && supabaseDb.findUserByPhoneOrEmail) { try { user = await supabaseDb.findUserByPhoneOrEmail(decoded.phone); } catch(e){} }
  if (!user) user = await localDb.findUserByPhoneOrEmail(decoded.phone);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  const currentPv = Number(user.password_version || 0);
  if (Number(decoded.pv || 0) !== currentPv) {
    return res.status(400).json({ error: 'This reset link is no longer valid. Please request a new OTP.' });
  }

  const newHash = bcrypt.hashSync(newPassword, 10);
  const nextPv = currentPv + 1;
  await persistPasswordHashEverywhere(user.id, user.phone, newHash);
  if (localDb.setUserPasswordVersion) await localDb.setUserPasswordVersion(user.id, nextPv);
  if (supabaseDb.isConfigured() && supabaseDb.setUserPasswordVersion) { try { await supabaseDb.setUserPasswordVersion(user.id, nextPv); } catch(e){} }

  res.json({ success: true, message: 'Password reset successful. Please login with your new password.' });
}));

// My Account: Fetch Customer Orders + Consultancy Bookings persistently across devices
app.get('/api/customer/account', requireCustomer, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const phone = String(req.customer.phone || '').trim();
  const email = String(req.customer.email || '').trim().toLowerCase();
  const userId = req.customer.id;

  let orders = [];
  if (supabaseDb.isConfigured()) {
    try {
      const sbOrders = await supabaseDb.findOrdersByQuery('', phone);
      if (Array.isArray(sbOrders)) {
        orders = sbOrders.filter(o => String(o.phone || '').replace(/\D/g, '').slice(-10) === phone.replace(/\D/g, '').slice(-10));
      }
    } catch (e) {}
  }
  const localOrders = (await localDb.findOrdersByQuery('', phone))
    .filter(o => String(o.phone || '').replace(/\D/g, '').slice(-10) === phone.replace(/\D/g, '').slice(-10));
  const seenOrderIds = new Set(orders.map(o => String(o.id)));
  for (const lo of localOrders) {
    if (!seenOrderIds.has(String(lo.id))) orders.push(lo);
  }

  let consultations = [];
  if (supabaseDb.isConfigured()) {
    try {
      const sbCons = await supabaseDb.getConsultationsByPhoneOrUser({ phone, user_id: userId, email });
      if (Array.isArray(sbCons)) consultations = sbCons;
    } catch (e) {}
  }
  const localCons = await localDb.getConsultationsByPhoneOrUser({ phone, user_id: userId, email });
  const seenConsCodes = new Set(consultations.map(c => c.booking_code));
  for (const lc of localCons) {
    if (!seenConsCodes.has(lc.booking_code)) consultations.push(lc);
  }

  res.json({
    user: { id: userId, name: req.customer.name, phone, email },
    orders,
    consultations
  });
}));

// ==========================================
// 5. STUDY ABROAD, IMMIGRATION & VISA CONSULTANCY
// ==========================================

async function getConsultancyConfig() {
  const s = await getSettings();
  return {
    ug_fee: Number(s.consultancy_ug_fee || 1499),
    pg_fee: Number(s.consultancy_pg_fee || 1999),
    tourist_fee: Number(s.consultancy_tourist_fee || 999),
    inquiry_email: s.consultancy_inquiry_email || 'consult@aashvihub.com',
    upi_id: s.consultancy_upi_id || 'aashvihub@upi',
    services: [
      { key: 'ug', label: "Study Abroad - Bachelor's Program (UG)", fee: Number(s.consultancy_ug_fee || 1499) },
      { key: 'pg', label: "Study Abroad - Master's Program (PG)", fee: Number(s.consultancy_pg_fee || 1999) },
      { key: 'tourist', label: 'Tourist / Travel Visa Guidance', fee: Number(s.consultancy_tourist_fee || 999) }
    ]
  };
}

function normalizePhone10(p) {
  const digits = String(p || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : String(p || '').trim();
}

async function resolveConsultationByCode(code) {
  let c = null;
  if (supabaseDb.isConfigured()) {
    try { c = await supabaseDb.getConsultationByCode(code); } catch (e) {}
  }
  if (!c) c = await localDb.getConsultationByCode(code);
  return c;
}

async function resolveConsultationById(id) {
  let c = null;
  if (supabaseDb.isConfigured()) {
    try { c = await supabaseDb.getConsultationById(id); } catch (e) {}
  }
  if (!c) c = await localDb.getConsultationById(id);
  return c;
}

// Public: Dynamic Consultation Fees & Inquiry Email
app.get('/api/consultancy/fees', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const cfg = await getConsultancyConfig();
  res.json(cfg);
}));

// Public: Book Consultation + Payment Reference (records Pending Verification until Admin approves payment)
app.post('/api/consultations', writeLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const fullName = String(b.full_name || '').trim().slice(0, 150);
  const phone = normalizePhone10(b.phone);
  const serviceType = String(b.service_type || '').trim().slice(0, 150);
  const paymentRef = String(b.payment_ref || '').trim();
  const ageVal = b.age !== undefined && b.age !== '' ? Number(b.age) : null;

  if (!fullName || phone.length !== 10 || !serviceType) {
    return res.status(400).json({ error: 'Full Name, 10-digit Phone Number, and Service Type are required' });
  }
  if (ageVal !== null && (!Number.isFinite(ageVal) || ageVal < 10 || ageVal > 100)) {
    return res.status(400).json({ error: 'Age must be between 10 and 100' });
  }
  if (!/^[A-Za-z0-9._-]{6,64}$/.test(paymentRef)) {
    return res.status(400).json({ error: 'Please enter a valid UPI Transaction Reference ID (6-64 alphanumeric characters)' });
  }

  const cfg = await getConsultancyConfig();
  let exactFee = cfg.ug_fee;
  const stLower = serviceType.toLowerCase();
  if (stLower.includes('master') || stLower.includes('pg')) exactFee = cfg.pg_fee;
  else if (stLower.includes('tourist') || stLower.includes('travel')) exactFee = cfg.tourist_fee;

  const authUser = getOptionalAuth(req);
  const userId = authUser && authUser.role === 'customer' ? authUser.id : null;

  const localConsAll = await localDb.getConsultations();
  let existingCount = localConsAll.length;
  if (supabaseDb.isConfigured()) {
    try {
      const sbAll = await supabaseDb.getConsultations();
      if (Array.isArray(sbAll)) existingCount = Math.max(existingCount, sbAll.length);
    } catch (e) {}
  }
  const bookingCode = `ASH-CONS-${101 + existingCount}`;

  const payload = {
    booking_code: bookingCode,
    user_id: userId,
    full_name: fullName,
    age: ageVal,
    phone,
    email: String(b.email || '').trim().toLowerCase().slice(0, 200),
    city_state: String(b.city_state || '').trim().slice(0, 200),
    highest_qualification: String(b.highest_qualification || '').trim().slice(0, 150),
    score_cgpa: String(b.score_cgpa || '').trim().slice(0, 50),
    passing_year: String(b.passing_year || '').trim().slice(0, 20),
    preferred_country: String(b.preferred_country || '').trim().slice(0, 100),
    service_type: serviceType,
    fee_paid: exactFee,
    payment_status: 'Pending Verification',
    payment_ref: paymentRef,
    status: 'Pending Approval',
    progress_stage: 'Application Received'
  };

  let sbRecord = null;
  if (supabaseDb.isConfigured()) {
    try {
      sbRecord = await supabaseDb.createConsultation(payload);
    } catch (e) {
      console.warn('[Supabase] createConsultation warning:', e.message);
    }
  }
  const localRecord = await localDb.createConsultation({
    ...payload,
    booking_code: (sbRecord && sbRecord.booking_code) || bookingCode
  });

  res.json({ success: true, consultation: sbRecord || localRecord });
}));

// Public: Track Consultation by Booking ID + Phone
app.all('/api/consultations/track', trackLimiter, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const code = String(req.body?.code || req.query?.code || '').trim().toUpperCase();
  const phone = normalizePhone10(req.body?.phone || req.query?.phone || '');
  if (!code || !phone) {
    return res.status(400).json({ error: 'Booking ID and Phone Number are required' });
  }

  const c = await resolveConsultationByCode(code);
  if (!c) {
    return res.status(404).json({ error: `No consultation found for Booking ID ${code}` });
  }
  if (normalizePhone10(c.phone) !== phone) {
    return res.status(403).json({ error: 'Phone number does not match this Booking ID' });
  }

  let messages = [];
  if (supabaseDb.isConfigured()) {
    try { messages = await supabaseDb.getConsultationMessages(code); } catch (e) {}
  }
  if (!messages || !messages.length) {
    messages = await localDb.getConsultationMessages(code);
  }

  res.json({ consultation: c, messages });
}));

// Live Chat: Get Messages (polls every 4s)
app.get('/api/consultations/:code/messages', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const code = String(req.params.code || '').trim().toUpperCase();
  const c = await resolveConsultationByCode(code);
  if (!c) return res.status(404).json({ error: 'Consultation not found' });

  const auth = getOptionalAuth(req);
  const phoneQuery = normalizePhone10(req.query.phone || '');
  const isAdmin = auth && auth.role === 'admin';
  const isConsultant = auth && auth.role === 'consultant' && (
    String(c.assigned_consultant_id) === String(auth.id) ||
    String(c.assigned_consultant_username || '').toLowerCase() === String(auth.username || '').toLowerCase()
  );
  const isCustomer = auth && auth.role === 'customer' && normalizePhone10(auth.phone) === normalizePhone10(c.phone);
  const isPhoneMatch = phoneQuery && phoneQuery === normalizePhone10(c.phone);

  if (!isAdmin && !isConsultant && !isCustomer && !isPhoneMatch) {
    return res.status(403).json({ error: 'Unauthorized to view messages for this consultation' });
  }

  let messages = [];
  if (supabaseDb.isConfigured()) {
    try { messages = await supabaseDb.getConsultationMessages(code); } catch (e) {}
  }
  if (!messages || !messages.length) {
    messages = await localDb.getConsultationMessages(code);
  }

  res.json({ consultation: c, messages });
}));

// Live Chat: Send Message (Student <-> Assigned Consultant / Admin)
app.post('/api/consultations/:code/messages', writeLimiter, wrap(async (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  const messageText = String(req.body?.message || '').trim().slice(0, 1000);
  if (!messageText) return res.status(400).json({ error: 'Message text cannot be empty' });

  const c = await resolveConsultationByCode(code);
  if (!c) return res.status(404).json({ error: 'Consultation not found' });

  if (c.status === 'Session Done') {
    return res.status(400).json({ error: 'This consultation session is completed and chat is locked.' });
  }
  if (c.status === 'Pending Approval' && !getOptionalAuth(req)?.role) {
    return res.status(400).json({ error: 'Chat will unlock once Dr. Mukul / Admin approves and assigns a consultant.' });
  }

  const auth = getOptionalAuth(req);
  const phoneBody = normalizePhone10(req.body?.phone || '');
  let senderRole = 'student';
  let senderName = c.full_name;

  if (auth && auth.role === 'consultant') {
    if (
      String(c.assigned_consultant_id) !== String(auth.id) &&
      String(c.assigned_consultant_username || '').toLowerCase() !== String(auth.username || '').toLowerCase()
    ) {
      return res.status(403).json({ error: 'You are not assigned to this student booking' });
    }
    senderRole = 'consultant';
    senderName = auth.name || c.assigned_consultant_name || 'Consultant';
  } else if (auth && auth.role === 'admin') {
    senderRole = 'consultant';
    senderName = auth.name || 'Admin Consultant';
  } else if (
    (auth && auth.role === 'customer' && normalizePhone10(auth.phone) === normalizePhone10(c.phone)) ||
    (phoneBody && phoneBody === normalizePhone10(c.phone))
  ) {
    senderRole = 'student';
    senderName = c.full_name;
  } else {
    return res.status(403).json({ error: 'Verification failed for sending messages' });
  }

  const msgPayload = {
    consultation_id: c.id,
    booking_code: c.booking_code,
    sender_role: senderRole,
    sender_name: senderName,
    message: messageText
  };

  let sbMsg = null;
  if (supabaseDb.isConfigured()) {
    try { sbMsg = await supabaseDb.addConsultationMessage(msgPayload); } catch (e) {}
  }
  const localMsg = await localDb.addConsultationMessage(msgPayload);

  // Move Approved & Assigned -> In Progress automatically on active chat
  if (c.status === 'Approved & Assigned') {
    const patch = { status: 'In Progress' };
    if (supabaseDb.isConfigured()) {
      try { await supabaseDb.updateConsultation(c.id, patch); } catch (e) {}
    }
    await localDb.updateConsultation(c.id, patch);
  }

  res.json({ success: true, message: sbMsg || localMsg });
}));

// ==========================================
// 6. ADMIN CONSULTANCY & CONSULTANTS APIS
// ==========================================

app.get('/api/admin/consultancy/summary', requireAdmin, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const fees = await getConsultancyConfig();

  let consultants = [];
  if (supabaseDb.isConfigured()) {
    try { consultants = await supabaseDb.getConsultants(); } catch (e) {}
  }
  if (!consultants || !consultants.length) {
    consultants = await localDb.getConsultants();
  }
  const safeConsultants = consultants.map(({ password_hash, ...rest }) => rest);

  let consultations = [];
  if (supabaseDb.isConfigured()) {
    try { consultations = await supabaseDb.getConsultations(); } catch (e) {}
  }
  const localCons = await localDb.getConsultations();
  const seen = new Set(consultations.map(c => c.booking_code));
  for (const lc of localCons) {
    if (!seen.has(lc.booking_code)) consultations.push(lc);
  }

  const pendingCount = consultations.filter(c => c.status === 'Pending Approval').length;
  res.json({ fees, consultants: safeConsultants, consultations, pendingCount });
}));

app.post('/api/admin/consultancy/settings', requireAdmin, wrap(async (req, res) => {
  const { ug_fee, pg_fee, tourist_fee, inquiry_email, upi_id } = req.body || {};
  const updates = {
    consultancy_ug_fee: String(Number(ug_fee || 1499)),
    consultancy_pg_fee: String(Number(pg_fee || 1999)),
    consultancy_tourist_fee: String(Number(tourist_fee || 999)),
    consultancy_inquiry_email: String(inquiry_email || 'consult@aashvihub.com').trim(),
    consultancy_upi_id: String(upi_id || 'aashvihub@upi').trim()
  };
  for (const [k, v] of Object.entries(updates)) {
    await localDb.setSetting(k, v);
    if (supabaseDb.isConfigured()) {
      try { await supabaseDb.setSetting(k, v); } catch (e) {}
    }
  }
  res.json({ success: true, message: 'Consultancy fees & email updated', fees: await getConsultancyConfig() });
}));

app.post('/api/admin/consultants', authLimiter, requireAdmin, wrap(async (req, res) => {
  const { name, username, password, specialty } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!name || !cleanUser || !password) {
    return res.status(400).json({ error: 'Name, Username, and Password are required' });
  }
  if (String(password).length < 6) {
    return res.status(400).json({ error: 'Consultant password must be at least 6 characters' });
  }

  let exists = null;
  if (supabaseDb.isConfigured()) {
    try { exists = await supabaseDb.getConsultantByUsername(cleanUser); } catch (e) {}
  }
  if (!exists) exists = await localDb.getConsultantByUsername(cleanUser);
  if (exists) {
    return res.status(400).json({ error: `Consultant username '${cleanUser}' already exists` });
  }

  const hash = bcrypt.hashSync(String(password), 10);
  let sbCreated = null;
  if (supabaseDb.isConfigured()) {
    try {
      sbCreated = await supabaseDb.createConsultant({ name, username: cleanUser, password_hash: hash, specialty });
    } catch (e) {
      console.warn('[Supabase] createConsultant warning:', e.message);
    }
  }
  const localCreated = await localDb.createConsultant({ name, username: cleanUser, password_hash: hash, specialty });
  const c = sbCreated || localCreated;
  const { password_hash, ...safe } = c;
  res.json({ success: true, consultant: safe });
}));

app.delete('/api/admin/consultants/:id', requireAdmin, wrap(async (req, res) => {
  const id = req.params.id;
  if (supabaseDb.isConfigured()) {
    try { await supabaseDb.deleteConsultant(id); } catch (e) {}
  }
  await localDb.deleteConsultant(id);
  res.json({ success: true });
}));

app.patch('/api/admin/consultations/:id/assign', requireAdmin, wrap(async (req, res) => {
  const id = req.params.id;
  const { consultant_id, progress_stage } = req.body || {};
  if (!consultant_id) return res.status(400).json({ error: 'Please select a consultant to assign' });

  let consultant = null;
  if (supabaseDb.isConfigured()) {
    try { consultant = await supabaseDb.getConsultantById(consultant_id); } catch (e) {}
  }
  if (!consultant) consultant = await localDb.getConsultantById(consultant_id);
  if (!consultant) return res.status(404).json({ error: 'Selected consultant not found' });

  const patch = {
    assigned_consultant_id: consultant.id,
    assigned_consultant_name: consultant.name,
    assigned_consultant_username: consultant.username,
    payment_status: 'Paid',
    status: 'Approved & Assigned',
    progress_stage: progress_stage || 'Document Review'
  };

  let updated = null;
  if (supabaseDb.isConfigured()) {
    try { updated = await supabaseDb.updateConsultation(id, patch); } catch (e) {}
  }
  const localUpdated = await localDb.updateConsultation(id, patch);
  res.json({ success: true, consultation: updated || localUpdated });
}));

app.patch('/api/admin/consultations/:id/status', requireAdmin, wrap(async (req, res) => {
  const id = req.params.id;
  const { status, progress_stage } = req.body || {};
  const patch = {};
  if (status) patch.status = status;
  if (progress_stage) patch.progress_stage = progress_stage;
  if (status === 'Session Done' && !progress_stage) patch.progress_stage = 'Session Done';
  if (progress_stage === 'Session Done' && !status) patch.status = 'Session Done';

  let updated = null;
  if (supabaseDb.isConfigured()) {
    try { updated = await supabaseDb.updateConsultation(id, patch); } catch (e) {}
  }
  const localUpdated = await localDb.updateConsultation(id, patch);
  res.json({ success: true, consultation: updated || localUpdated });
}));

// ==========================================
// 7. DEDICATED CONSULTANT PORTAL (/consult)
// ==========================================

app.post('/api/consultant/login', authLimiter, wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!cleanUser || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  let consultant = null;
  if (supabaseDb.isConfigured()) {
    try { consultant = await supabaseDb.getConsultantByUsername(cleanUser); } catch (e) {}
  }
  if (!consultant) {
    consultant = await localDb.getConsultantByUsername(cleanUser);
  }

  if (!consultant || !consultant.password_hash) {
    return res.status(401).json({ error: 'Invalid consultant username or password' });
  }

  let valid = false;
  try {
    valid = bcrypt.compareSync(String(password), consultant.password_hash);
  } catch {
    valid = false;
  }
  if (!valid) {
    return res.status(401).json({ error: 'Invalid consultant username or password' });
  }

  const token = jwt.sign(
    { id: consultant.id, username: consultant.username, name: consultant.name, role: 'consultant' },
    JWT_SECRET,
    { expiresIn: '12h' }
  );
  res.json({
    success: true,
    token,
    consultant: { id: consultant.id, name: consultant.name, username: consultant.username, specialty: consultant.specialty }
  });
}));

app.get('/api/consultant/me', requireConsultant, wrap(async (req, res) => {
  res.json({ consultant: req.consultant });
}));

app.get('/api/consultant/consultations', requireConsultant, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  let list = [];
  if (supabaseDb.isConfigured()) {
    try { list = await supabaseDb.getConsultationsByConsultant(req.consultant.id); } catch (e) {}
  }
  const localList = await localDb.getConsultationsByConsultant(req.consultant.id);
  const seen = new Set(list.map(c => c.booking_code));
  for (const lc of localList) {
    if (!seen.has(lc.booking_code)) list.push(lc);
  }
  // Also match by assigned_consultant_username cleanly across DB syncs
  if (!list.length) {
    const allLocal = await localDb.getConsultations();
    list = allLocal.filter(c => String(c.assigned_consultant_username || '').toLowerCase() === req.consultant.username.toLowerCase());
  }
  res.json(list);
}));

app.patch('/api/consultant/consultations/:id', requireConsultant, wrap(async (req, res) => {
  const id = req.params.id;
  const existing = await resolveConsultationById(id);
  if (!existing) return res.status(404).json({ error: 'Consultation not found' });

  const ownsBooking = String(existing.assigned_consultant_id) === String(req.consultant.id) ||
    String(existing.assigned_consultant_username || '').toLowerCase() === req.consultant.username.toLowerCase();
  if (!ownsBooking) {
    return res.status(403).json({ error: 'You can only update consultations assigned to you' });
  }

  const { status, progress_stage } = req.body || {};
  const patch = {};
  if (status) patch.status = status;
  if (progress_stage) patch.progress_stage = progress_stage;
  if (status === 'Session Done' && !progress_stage) patch.progress_stage = 'Session Done';

  let updated = null;
  if (supabaseDb.isConfigured()) {
    try { updated = await supabaseDb.updateConsultation(id, patch); } catch (e) {}
  }
  const localUpdated = await localDb.updateConsultation(id, patch);
  res.json({ success: true, consultation: updated || localUpdated });
}));

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  console.log(`✓ Aashvi Hub Server running on http://localhost:${PORT}`);
  console.log(`✓ Admin Portal: http://localhost:${PORT}/admin`);
  await checkMysqlConnection();
});
