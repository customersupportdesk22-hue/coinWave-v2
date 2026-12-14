'use strict';
const express = require('express'), mongoose = require('mongoose'), crypto = require('crypto');
const bcrypt = require('bcryptjs'), auth = require('./auth'), ledger = require('./ledger'), tiers = require('./tiers');
const router = express.Router(), MIN = 100, MAX = 150000;
// Trade requirement: a customer must trade this multiple of their qualifying deposits before withdrawing.
// WITHDRAW_TRADE_SCOPE=bonus (default): applies to deposits that earned a bonus. 'all': applies to every paid deposit.
// WITHDRAW_TRADE_MULTIPLIER=0 turns the rule off.
const TRADE_MULT = Math.max(0, Number(process.env.WITHDRAW_TRADE_MULTIPLIER === undefined || process.env.WITHDRAW_TRADE_MULTIPLIER === '' ? 1 : process.env.WITHDRAW_TRADE_MULTIPLIER) || 0);
const TRADE_ALL = String(process.env.WITHDRAW_TRADE_SCOPE || 'bonus').toLowerCase() === 'all';
const kesText = n => 'KSh ' + Math.ceil(n).toLocaleString('en-KE');
// Completed real orders (buys and sells) since the first qualifying deposit count towards the requirement.
async function tradeStatus(userId) {
  const off = { enabled: false, requiredKes: 0, tradedKes: 0, remainingKes: 0, met: true };
  if (!TRADE_MULT) return off;
  const filter = { userId, status: 'paid' };
  if (!TRADE_ALL) filter.bonusKes = { $nin: ['0', '', null] };
  const deposits = await require('./deposits').Deposit.find(filter).select('amountKes bonusKes paidAt createdAt').lean();
  if (!deposits.length) return off;
  const base = deposits.reduce((t, d) => t + (Number(d.amountKes) || 0) + (Number(d.bonusKes) || 0), 0);
  const since = new Date(Math.min.apply(null, deposits.map(d => new Date(d.paidAt || d.createdAt).getTime())));
  const orders = await require('./orders').Order.find({ userId, status: 'completed', completedAt: { $gte: since } })
    .select('totalFiat totalUsd exchangeRate currency').limit(5000).lean();
  const traded = orders.reduce((t, o) => t + (o.currency === 'KES' ? Number(o.totalFiat) : Number(o.totalUsd) * Number(o.exchangeRate)) || t, 0);
  const requiredKes = Math.ceil(base * TRADE_MULT), tradedKes = Math.floor(traded);
  const remainingKes = Math.max(0, requiredKes - tradedKes);
  return { enabled: true, requiredKes, tradedKes: Math.min(tradedKes, requiredKes), remainingKes, met: remainingKes === 0, scope: TRADE_ALL ? 'all' : 'bonus' };
}
const W = mongoose.models.CWWithdrawal || mongoose.model('CWWithdrawal', new mongoose.Schema({
  reference: { type: String, unique: true }, userId: { type: String, index: true },
  amountKes: Number, phone: String, receipt: String, method: String, bank: String, account: String, accountName: String,
  status: { type: String, enum: ['pending', 'paid', 'rejected'], default: 'pending' }
}, { timestamps: true }));
const locked = id => ({ ownerType: 'user', ownerId: id, bucket: 'locked' });
const free = id => ({ ownerType: 'user', ownerId: id, bucket: 'available' });
const fail = (res, status, error) => res.status(status).json({ error });
async function tx(work) {
  const session = await mongoose.startSession();
  try { await session.withTransaction(() => work(session)); } finally { await session.endSession(); }
}
async function customer(req, res, next) {
  const user = await auth.authUser(req);
  if (!user) return fail(res, 401, 'Please log in.');
  if (user.accountStatus === 'suspended') return fail(res, 403, 'This account is suspended. Contact support.');
  req.user = user; next();
}
router.get('/my', customer, async (req, res, next) => {
  try { res.json({ withdrawals: await W.find({ userId: String(req.user._id) }).sort({ createdAt: -1 }).limit(20).lean() }); } catch (e) { next(e); }
});
router.get('/requirement', customer, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store'); res.json(await tradeStatus(String(req.user._id))); } catch (e) { next(e); }
});
router.get('/limits', customer, async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store'); res.json(await tiers.summary(String(req.user._id))); } catch (e) { next(e); }
});
router.post('/', customer, async (req, res, next) => {
  try {
    const amount = Number(req.body?.amount), id = String(req.user._id);
    let phone = String(req.body?.phone || '').replace(/\D/g, '').replace(/^254/, '0');
    if (!Number.isInteger(amount) || amount < MIN || amount > MAX) return fail(res, 400, `Enter a whole amount from KSh ${MIN} to ${MAX}.`);
    const method = String(req.body?.method || '');
    const bank = String(req.body?.bank || ''), account = String(req.body?.account || '').replace(/\s/g, ''), accountName = String(req.body?.accountName || '').trim().slice(0, 80);
    if (!['M-Pesa', 'Airtel Money', 'Bank'].includes(method)) return fail(res, 400, 'Choose a withdrawal method.');
    if (method === 'Bank') {
      if (!require('./banks').some(b => b.name === bank)) return fail(res, 400, 'Choose your bank.');
      if (!/^\d{6,20}$/.test(account) || accountName.length < 2) return fail(res, 400, 'Enter the account number and account name.');
      phone = '';
    } else if (!/^0[17]\d{8}$/.test(phone)) return fail(res, 400, `Enter a valid ${method} number.`);
    const lim = await tiers.summary(id);
    if (amount > lim.remainingTodayKes) {
      return fail(res, 403, lim.remainingTodayKes <= 0
        ? `You have reached your ${lim.tier} daily limit of ${kesText(lim.dailyLimitKes)}. It resets at midnight (East Africa Time).`
        : `Your ${lim.tier} daily limit is ${kesText(lim.dailyLimitKes)}. You can withdraw up to ${kesText(lim.remainingTodayKes)} more today.`);
    }
    const need = await tradeStatus(id);
    if (!need.met) return fail(res, 403, `Trade ${kesText(need.remainingKes)} more to unlock withdrawals. Trading volume so far: ${kesText(need.tradedKes)} of ${kesText(need.requiredKes)}.`);
    if (!await bcrypt.compare(String(req.body?.password || ''), req.user.passwordHash)) return fail(res, 403, 'Wrong password.');
    const reference = 'WD-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex');
    await tx(async session => {
      await ledger.transfer({ reference, description: 'Withdrawal request', asset: 'KES', amount: String(amount), from: free(id), to: locked(id), session });
      await W.create([{ reference, userId: id, amountKes: amount, phone, method, ...(method === 'Bank' ? { bank, account, accountName } : {}) }], { session });
    });
    res.status(201).json({ reference });
  } catch (e) {
    if (e.message === 'Insufficient available balance.') return fail(res, 409, 'Not enough KSh in your wallet.');
    next(e);
  }
});
router.get('/admin', auth.requirePermission('orders.manage'), async (req, res, next) => {
  try { res.json({ withdrawals: await W.find({ status: 'pending' }).sort({ createdAt: 1 }).limit(100).lean() }); } catch (e) { next(e); }
});
// paid: admin has already sent the M-Pesa money. reject: return it to the wallet.
router.post('/admin/:reference/:action', auth.requirePermission('orders.manage'), async (req, res, next) => {
  try {
    const paid = req.params.action === 'paid';
    if (!paid && req.params.action !== 'reject') return fail(res, 404, 'Unknown action.');
    const receipt = String(req.body?.receipt || '').trim().slice(0, 40);
    if (paid && !receipt) return fail(res, 400, 'Enter the payment reference.');
    let done = false;
    await tx(async session => {
      const w = await W.findOneAndUpdate({ reference: String(req.params.reference), status: 'pending' },
        { status: paid ? 'paid' : 'rejected', receipt }, { new: true, session });
      done = Boolean(w);
      if (!w) return;
      await ledger.transfer({ reference: w.reference + (paid ? '-PAID' : '-BACK'), description: paid ? 'Withdrawal paid' : 'Withdrawal returned',
        asset: 'KES', amount: String(w.amountKes), from: locked(w.userId),
        to: paid ? { ownerType: 'platform', ownerId: 'hashpay-clearing', bucket: 'external_clearing' } : free(w.userId), session });
    });
    return done ? res.json({ ok: true }) : fail(res, 409, 'Already handled.');
  } catch (e) { next(e); }
});
router.tradeStatus = tradeStatus;
module.exports = router;
