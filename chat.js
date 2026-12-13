'use strict';
const express = require('express'), mongoose = require('mongoose'), auth = require('./auth');
const router = express.Router();
const M = mongoose.models.CWChat || mongoose.model('CWChat', new mongoose.Schema({
  userId: { type: String, index: true }, from: String, text: String, human: Boolean
}, { timestamps: true }));
const SYSTEM = `You are CoinWave's AI assistant. Keep answers short and plain. Facts: customers deposit with M-Pesa; withdrawals go to M-Pesa, Airtel Money or a Kenyan bank, are paid manually by the team and take up to 24 hours depending on amount and method; the demo account uses practice money; live trading may be closed. You cannot see accounts or change anything. Never give investment advice or promise profit. Never ask for a PIN or password. For account problems, missing money or anything you do not know, tell them to tap "Talk to a person".`;
async function ask(history) {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 1000, system: SYSTEM,
        messages: history.map(m => ({ role: m.from === 'user' ? 'user' : 'assistant', content: m.text })) })
    });
    if (!r.ok) return null;
    const d = await r.json();
    return d.content.filter(c => c.type === 'text').map(c => c.text).join('').trim().slice(0, 2000) || null;
  } catch { return null; }
}
router.use(async (req, res, next) => {
  try {
    req.user = await auth.authUser(req);
    return req.user ? next() : res.status(401).json({ error: 'Please log in to chat.' });
  } catch (e) { next(e); }
});
const thread = async id => (await M.find({ userId: id }).sort({ createdAt: -1 }).limit(30).lean()).reverse();
router.get('/', async (req, res, next) => { try { res.json({ messages: await thread(String(req.user._id)) }); } catch (e) { next(e); } });
router.post('/', async (req, res, next) => {
  try {
    const id = String(req.user._id), text = String(req.body?.text || '').trim().slice(0, 1000), human = Boolean(req.body?.human);
    if (!text) return res.status(400).json({ error: 'Type a message.' });
    if (await M.countDocuments({ userId: id, from: 'user', createdAt: { $gte: new Date(Date.now() - 600000) } }) >= 20) return res.status(429).json({ error: 'Please wait a few minutes.' });
    await M.create({ userId: id, from: 'user', text, human });
    if (!human) await M.create({ userId: id, from: 'ai', text: await ask(await thread(id)) || 'I cannot answer right now. Tap "Talk to a person" and the team will reply here.' });
    res.json({ messages: await thread(id) });
  } catch (e) { next(e); }
});
const staff = auth.requirePermission('orders.manage');
router.get('/admin', staff, async (req, res, next) => {
  try {
    const rows = await M.aggregate([{ $sort: { createdAt: -1 } }, { $group: { _id: '$userId', last: { $first: '$$ROOT' } } }, { $match: { 'last.from': 'user', 'last.human': true } }, { $limit: 50 }]);
    res.json({ waiting: rows.map(r => ({ userId: r._id, text: r.last.text })) });
  } catch (e) { next(e); }
});
router.post('/admin/:userId', staff, async (req, res, next) => {
  try {
    const text = String(req.body?.text || '').trim().slice(0, 1000);
    if (!text) return res.status(400).json({ error: 'Type a reply.' });
    await M.create({ userId: String(req.params.userId), from: 'team', text });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
module.exports = router;
