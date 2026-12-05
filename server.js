import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import nodemailer from 'nodemailer';
import crypto from 'node:crypto';

const env = process.env;
const PRODUCTS = [ // id = index. Prices are the source of truth (client prices are ignored).
  ['Nemlendirici yüz kremi', 85], ['Mat ruj', 60], ['Bebek bezi', 140], ['Çocuk oyuncak seti', 95],
  ['Oversize tişört', 120], ['Kapüşonlu sweatshirt', 250], ['Roman', 70], ['Çocuk masal kitabı', 55],
  ['Eşofman takımı', 300], ['Kamp çadırı', 420], ['Günlük spor ayakkabı', 450], ['Sırt çantası', 200],
].map(([name, price], id) => ({ id, name, price }));

const db = new DatabaseSync(env.DB_PATH || 'corvane.db');
db.exec(`CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY AUTOINCREMENT, no TEXT UNIQUE, created_at TEXT, name TEXT, phone TEXT, addr TEXT,
  items TEXT, total INTEGER, currency TEXT DEFAULT 'TMT', payment_method TEXT DEFAULT 'cash',
  paid INTEGER DEFAULT 0, status TEXT DEFAULT 'new', notified INTEGER DEFAULT 0)`);

const mailer = env.SMTP_HOST && env.SMTP_USER ? nodemailer.createTransport({
  host: env.SMTP_HOST, port: +env.SMTP_PORT || 465, secure: (+env.SMTP_PORT || 465) === 465,
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } }) : null;

const view = r => ({ ...r, items: JSON.parse(r.items), paid: !!r.paid, notified: undefined });

async function notify(o) {
  let ok = true;
  const lines = o.items.map(i => `- ${i.name} x${i.q} = ${i.price * i.q} TMT`).join('\n');
  const text = `Yeni sipariş ${o.no}\n\nAd: ${o.name}\nTelefon: ${o.phone}\nAdres: ${o.addr}\n\n${lines}\n\nToplam: ${o.total} TMT\nÖdeme: ${o.payment_method} (ödendi: ${o.paid ? 'evet' : 'hayır'})`;
  if (mailer && env.MAIL_TO) {
    try { await mailer.sendMail({ from: env.MAIL_FROM || env.SMTP_USER, to: env.MAIL_TO, subject: `Corvane sipariş ${o.no} - ${o.total} TMT`, text }); }
    catch (e) { ok = false; console.error('mail failed', e.message); }
  }
  if (env.WEBHOOK_URL) {
    const body = JSON.stringify({ event: 'order.created', order: o });
    const sig = crypto.createHmac('sha256', env.WEBHOOK_SECRET || '').update(body).digest('hex');
    try {
      const r = await fetch(env.WEBHOOK_URL, { method: 'POST', body, signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', 'X-Corvane-Signature': 'sha256=' + sig } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
    } catch (e) { ok = false; console.error('webhook failed', e.message); }
  }
  db.prepare('UPDATE orders SET notified=? WHERE no=?').run(ok ? 1 : 0, o.no);
}

const hits = new Map(); // simple per-IP limit: 10 orders / hour
const limited = ip => { const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < 3.6e6); a.push(now); hits.set(ip, a); return a.length > 10; };
const admin = (req, res, next) => {
  const k = Buffer.from((req.get('authorization') || '').replace(/^Bearer /, '')), a = Buffer.from(env.ADMIN_KEY || '');
  if (!a.length || k.length !== a.length || !crypto.timingSafeEqual(k, a)) return res.status(401).json({ error: 'unauthorized' });
  next();
};

const app = express();
app.set('trust proxy', 1); // behind HTTPS proxy: real client IP for rate limit
app.use(express.json({ limit: '20kb' }));
app.use(express.static('public'));

app.post('/api/orders', (req, res) => {
  if (limited(req.ip)) return res.status(429).json({ error: 'too_many' });
  const { name, phone, addr, items } = req.body || {};
  const s = v => typeof v === 'string' ? v.trim().slice(0, 300) : '';
  if (!s(name) || !s(phone) || !s(addr) || !Array.isArray(items) || !items.length || items.length > 50)
    return res.status(400).json({ error: 'invalid' });
  const lines = [];
  for (const it of items) {
    const p = PRODUCTS[it?.id], q = Math.floor(+it?.q);
    if (!p || !(q >= 1 && q <= 99)) return res.status(400).json({ error: 'invalid_item' });
    lines.push({ id: p.id, name: p.name, price: p.price, q });
  }
  const total = lines.reduce((t, l) => t + l.price * l.q, 0);
  const no = 'CV-' + crypto.randomInt(10000, 99999);
  db.prepare('INSERT INTO orders(no,created_at,name,phone,addr,items,total) VALUES(?,?,?,?,?,?,?)')
    .run(no, new Date().toISOString(), s(name), s(phone), s(addr), JSON.stringify(lines), total);
  const o = view(db.prepare('SELECT * FROM orders WHERE no=?').get(no));
  notify(o); // fire and forget; the customer is not kept waiting
  res.status(201).json({ no, total });
});

app.get('/api/orders', admin, (req, res) => {
  const rows = req.query.status ? db.prepare('SELECT * FROM orders WHERE status=? ORDER BY id DESC').all(req.query.status)
    : db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 200').all();
  res.json(rows.map(view));
});

app.patch('/api/orders/:no', admin, (req, res) => {
  const { status, paid } = req.body || {};
  const ok = ['new', 'confirmed', 'shipped', 'delivered', 'cancelled'];
  if (status !== undefined && !ok.includes(status)) return res.status(400).json({ error: 'bad_status' });
  const r = db.prepare('UPDATE orders SET status=COALESCE(?,status), paid=COALESCE(?,paid) WHERE no=?')
    .run(status ?? null, paid === undefined ? null : (paid ? 1 : 0), req.params.no);
  if (!r.changes) return res.status(404).json({ error: 'not_found' });
  res.json(view(db.prepare('SELECT * FROM orders WHERE no=?').get(req.params.no)));
});

app.listen(+env.PORT || 3000, () => console.log('Corvane running'));
