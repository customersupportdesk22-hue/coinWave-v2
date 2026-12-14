'use strict';
// Price alerts sent by push notification, even when the app is closed.
const express = require('express'), mongoose = require('mongoose'), webpush = require('web-push');
const auth = require('./auth'), ledger = require('./ledger');
const router = express.Router();
const Alert = mongoose.models.CWAlert || mongoose.model('CWAlert', new mongoose.Schema({
  userId: String, asset: String, subscription: Object, up: Number, down: Number, upPrice: Number, downPrice: Number
}, { timestamps: true }).index({ userId: 1, asset: 1 }, { unique: true }));
const Keys = mongoose.models.CWPushKeys || mongoose.model('CWPushKeys', new mongoose.Schema({ _id: String, publicKey: String, privateKey: String }));
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

let ready = null;
function keys() {
  if (!ready) ready = (async () => {
    const fresh = webpush.generateVAPIDKeys();
    const k = await Keys.findOneAndUpdate({ _id: 'vapid' }, { $setOnInsert: fresh }, { upsert: true, new: true }).lean();
    webpush.setVapidDetails(process.env.PUSH_CONTACT || 'https://coinwave-v2.onrender.com', k.publicKey, k.privateKey);
    return k;
  })().catch(e => { ready = null; throw e; });
  return ready;
}

router.get('/key', async (req, res, next) => {
  try { res.json({ publicKey: (await keys()).publicKey }); } catch (e) { next(e); }
});

router.post('/', async (req, res, next) => {
  try {
    const user = await auth.authUser(req);
    if (!user) return res.status(401).json({ error: 'Please log in.' });
    const b = req.body || {}, userId = String(user._id), asset = String(b.asset || '').toUpperCase();
    const num = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
    if (!/^[A-Z0-9]{2,10}$/.test(asset) || asset === 'KES') return res.status(400).json({ error: 'Invalid coin.' });
    const up = num(b.up), down = num(b.down);
    if (!up && !down) { await Alert.deleteOne({ userId, asset }); return res.json({ ok: true }); }
    const sub = b.subscription || {};
    let host = '';
    try { const u = new URL(sub.endpoint); if (u.protocol === 'https:') host = u.hostname; } catch (e) { /* invalid */ }
    if (!PUSH_HOSTS.test(host) || !sub.keys) return res.status(400).json({ error: 'Turn on notifications first.' });
    await Alert.updateOne({ userId, asset }, {
      subscription: { endpoint: String(sub.endpoint), keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } },
      up, down, upPrice: up ? num(b.upPrice) : 0, downPrice: down ? num(b.downPrice) : 0
    }, { upsert: true });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

let running = false;
async function check() {
  if (running || mongoose.connection.readyState !== 1) return;
  running = true;
  try {
    const alerts = await Alert.find({}).lean(), prices = {};
    for (const a of alerts) {
      if (!(a.asset in prices)) {
        try {
          const r = await fetch(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${a.asset}USDT`, { signal: AbortSignal.timeout(4000) });
          prices[a.asset] = r.ok ? Number((await r.json()).price) : 0;
        } catch (e) { prices[a.asset] = 0; }
      }
      const p = prices[a.asset];
      const side = !(p > 0) ? '' : a.upPrice > 0 && p >= a.upPrice ? 'up' : a.downPrice > 0 && p <= a.downPrice ? 'down' : '';
      if (!side) continue;
      // Claim the alert first so it is only sent once.
      const claim = await Alert.updateOne({ _id: a._id, [side]: { $gt: 0 } }, { [side]: 0, [side + 'Price']: 0 });
      if (!claim.modifiedCount) continue;
      const held = Number(await ledger.getBalance({ ownerType: 'user', ownerId: a.userId, asset: a.asset }));
      if (!(held > 0)) { await Alert.deleteOne({ _id: a._id }); continue; }
      try {
        await keys();
        const title = `${a.asset} reached your ${side === 'up' ? '+' + a.up + '% target' : '−' + a.down + '% limit'}`;
        await webpush.sendNotification(a.subscription, JSON.stringify({ title, body: 'Open CoinWave to check the price and decide whether to sell.' }), { TTL: 600, urgency: 'high' });
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) await Alert.deleteOne({ _id: a._id });
        else console.error('Price alert not sent:', e.statusCode || e.message);
      }
    }
  } catch (e) { console.error('Price alert check failed:', e.message); } finally { running = false; }
}
setInterval(check, 20000).unref();

module.exports = router;
module.exports.check = check;
