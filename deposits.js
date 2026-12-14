'use strict';

const express = require('express');
const mongoose = require('mongoose');
const crypto = require('crypto');
const auth = require('./auth');
const ledger = require('./ledger');

const router = express.Router();
const MIN_DEPOSIT = Number(process.env.HASHPAY_MIN_DEPOSIT_KES) || 855;
const MAX_DEPOSIT = Number(process.env.HASHPAY_MAX_DEPOSIT_KES) || 150000;
// Welcome bonus: credited to the wallet after a confirmed deposit of at least BONUS_MIN_KES.
// By default each customer receives it once, on their first qualifying deposit.
const BONUS_KES = Math.max(0, Math.floor(Number(process.env.DEPOSIT_BONUS_KES === undefined || process.env.DEPOSIT_BONUS_KES === '' ? 200 : process.env.DEPOSIT_BONUS_KES)) || 0);
const BONUS_MIN_KES = Math.max(1, Math.floor(Number(process.env.DEPOSIT_BONUS_MIN_KES) || 855));
const BONUS_ONCE = String(process.env.DEPOSIT_BONUS_ONCE || 'true').toLowerCase() !== 'false';
const ACCOUNT_ID = String(process.env.HASHPAY_ACCOUNT_ID || '').trim();
const API_KEY = String(process.env.HASHPAY_API_KEY || '').trim();
const WEBHOOK_SECRET = String(process.env.HASHPAY_WEBHOOK_SECRET || '').trim();

const depositSchema = new mongoose.Schema({
  reference: { type: String, required: true, unique: true, index: true },
  userId: { type: String, required: true, index: true },
  amountKes: { type: String, required: true },
  phone: { type: String, required: true },
  accountId: { type: String, required: true },
  checkoutId: { type: String, default: '' },
  merchantRequestId: { type: String, default: '' },
  providerTransactionId: { type: String, unique: true, sparse: true },
  receipt: { type: String, default: '' },
  bonusKes: { type: String, default: '0' },
  status: { type: String, enum: ['initiating', 'pending', 'paid', 'failed', 'review'], default: 'initiating', index: true },
  paidAt: Date,
  failureReason: String,
  failureKind: { type: String, default: '' }
}, { timestamps: true });

const Deposit = mongoose.models.CWDeposit || mongoose.model('CWDeposit', depositSchema);

function bonusReference(userId, depositReference) {
  return BONUS_ONCE ? 'BONUS:FIRST:' + userId : 'BONUS:' + depositReference;
}

// True when the customer can still receive the bonus on a qualifying deposit.
async function bonusAvailable(userId) {
  if (!BONUS_KES) return false;
  if (!BONUS_ONCE) return true;
  const taken = await ledger.LedgerTransaction.findOne({ reference: 'BONUS:FIRST:' + String(userId) }).select('_id').lean();
  return !taken;
}

async function bonusFor(userId, amount) {
  return amount >= BONUS_MIN_KES && await bonusAvailable(userId) ? BONUS_KES : 0;
}

// Credits the bonus once. Returns the amount actually credited for this deposit (0 if none).
async function creditBonus(deposit, amount) {
  if (!BONUS_KES || amount < BONUS_MIN_KES) return 0;
  const reference = bonusReference(deposit.userId, deposit.reference);
  const wasTaken = await ledger.LedgerTransaction.findOne({ reference }).select('metadata').lean();
  if (wasTaken) return wasTaken.metadata && wasTaken.metadata.depositReference === deposit.reference ? BONUS_KES : 0;
  try {
    await ledger.transfer({
      reference,
      description: 'CoinWave deposit bonus',
      asset: 'KES',
      amount: String(BONUS_KES),
      from: { ownerType: 'platform', ownerId: 'promo-bonus', bucket: 'external_clearing' },
      to: { ownerType: 'user', ownerId: deposit.userId, bucket: 'available' },
      allowNegativeSource: true,
      metadata: { type: 'deposit_bonus', depositReference: deposit.reference, depositKes: amount }
    });
  } catch (error) {
    console.error('CoinWave bonus credit failed:', error.message);
  }
  // Two deposits can race: only the one that owns the ledger entry gets the bonus.
  const posted = await ledger.LedgerTransaction.findOne({ reference }).select('metadata').lean();
  return posted && posted.metadata && posted.metadata.depositReference === deposit.reference ? BONUS_KES : 0;
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return '254' + digits.slice(1);
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  return '';
}

function reasonKind(reason) {
  const r = String(reason || '');
  if (/insufficient|low.*balance|balance.*low|not enough funds/i.test(r)) return 'insufficient';
  if (/wrong.*pin|incorrect.*pin|invalid.*pin|pin.*incorrect|pin.*wrong|initiator information is invalid|initiator.*invalid|\b2001\b/i.test(r)) return 'wrong-pin';
  if (/cancel/i.test(r)) return 'cancelled';
  if (/no response|timeout|timed out|expire|\b1037\b|\b1038\b/i.test(r)) return 'noresponse';
  return 'failed';
}
const REASON_TEXT = {
  insufficient: 'The deposit was not completed because of insufficient M-Pesa balance. Top up and try again.',
  'wrong-pin': 'The M-Pesa PIN entered was incorrect. Check your PIN and try again.',
  cancelled: 'The M-Pesa request was cancelled. You can start a new deposit when you are ready.',
  noresponse: 'We did not get a response from your phone. If the prompt is still showing, enter your PIN. Otherwise start a new deposit.',
  failed: 'The deposit was not completed. No money was taken. Please try again.'
};

function validSignature(rawBody, signature) {
  if (!WEBHOOK_SECRET || !Buffer.isBuffer(rawBody)) return false;
  const expected = Buffer.from('sha256=' + crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex'));
  const actual = Buffer.from(String(signature || ''));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

async function currentUser(req, res) {
  const user = await auth.authUser(req).catch(() => null);
  if (!user) {
    res.status(401).json({ error: 'Please sign in before making a deposit.' });
    return null;
  }
  if (user.accountStatus === 'suspended') {
    res.status(403).json({ error: 'This account is suspended.' });
    return null;
  }
  return user;
}

router.get('/bonus', async (req, res) => {
  const user = await auth.authUser(req).catch(() => null);
  const eligible = BONUS_KES > 0 && (user ? await bonusAvailable(String(user._id)) : true);
  res.set('Cache-Control', 'no-store');
  return res.json({ enabled: BONUS_KES > 0, amountKes: BONUS_KES, minKes: BONUS_MIN_KES, firstDepositOnly: BONUS_ONCE, eligible, signedIn: !!user });
});

router.post('/initiate', async (req, res) => {
  const user = await currentUser(req, res);
  if (!user) return;
  const amount = Number(req.body && req.body.amount);
  const phone = normalizePhone(req.body && req.body.phone);
  if (!Number.isSafeInteger(amount) || amount < MIN_DEPOSIT || amount > MAX_DEPOSIT) {
    return res.status(400).json({ error: 'Enter a whole-number deposit between KSh ' + MIN_DEPOSIT.toLocaleString('en-KE') + ' and KSh ' + MAX_DEPOSIT.toLocaleString('en-KE') + '.' });
  }
  if (!phone) return res.status(400).json({ error: 'Enter a valid Kenyan M-Pesa number, for example 07XXXXXXXX.' });
  if (!ACCOUNT_ID || !API_KEY || !WEBHOOK_SECRET) {
    return res.status(503).json({ error: 'HashPay is not fully configured yet. Please contact support.' });
  }

  const bonusKes = await bonusFor(String(user._id), amount).catch(() => 0);
  const reference = 'CW' + crypto.randomBytes(9).toString('hex').toUpperCase();
  const deposit = await Deposit.create({
    reference, userId: String(user._id), amountKes: String(amount), phone,
    accountId: ACCOUNT_ID, status: 'initiating'
  });

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    let response;
    try {
      response = await fetch('https://api.hashback.co.ke/initiatestk', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: API_KEY, account_id: ACCOUNT_ID, amount: String(amount), msisdn: phone, reference })
      });
    } finally {
      clearTimeout(timeout);
    }
    const data = await response.json().catch(() => ({}));
    const checkoutId = String(data.checkout_id || data.CheckoutRequestID || '');
    if (!response.ok || data.success !== true || !checkoutId) {
      deposit.status = 'failed';
      deposit.failureReason = String(data.message || data.ResponseDescription || 'HashPay did not accept the request').slice(0, 200);
      await deposit.save();
      return res.status(502).json({ error: 'HashPay could not start the M-Pesa prompt. Please try again.' });
    }
    deposit.status = 'pending';
    deposit.checkoutId = checkoutId.slice(0, 120);
    deposit.merchantRequestId = String(data.MerchantRequestID || '').slice(0, 120);
    await deposit.save();
    return res.status(202).json({
      success: true,
      reference,
      amount: String(amount),
      bonusKes: String(bonusKes),
      phone,
      status: 'pending',
      message: 'Check your phone and enter your M-Pesa PIN to approve the payment. Your wallet is credited after HashPay confirms payment.'
    });
  } catch (error) {
    deposit.status = 'failed';
    deposit.failureReason = String(error.message || 'Network error').slice(0, 200);
    await deposit.save();
    return res.status(502).json({ error: 'We could not reach HashPay. Please try again shortly.' });
  }
});

router.get('/status/:reference', async (req, res) => {
  const user = await currentUser(req, res);
  if (!user) return;
  const reference = String(req.params.reference || '');
  if (!/^CW[A-F0-9]{18}$/.test(reference)) return res.status(404).json({ error: 'Deposit not found.' });
  const d = await Deposit.findOne({ reference, userId: String(user._id) }).select('reference amountKes bonusKes status receipt failureKind').lean();
  if (!d) return res.status(404).json({ error: 'Deposit not found.' });
  res.set('Cache-Control', 'no-store');
  return res.json({ reference: d.reference, amountKes: d.amountKes, bonusKes: d.bonusKes || '0', status: d.status, receipt: d.receipt || '',
    message: d.status === 'failed' ? (REASON_TEXT[d.failureKind] || REASON_TEXT.failed) : d.status === 'review' ? 'Your payment is being verified by our team. Your wallet is updated once it is confirmed.' : '' });
});

// Admin: read-only list of M-Pesa deposits.
router.get('/admin', auth.requirePermission('orders.view'), async (req, res, next) => {
  try {
    const rows = await Deposit.find({}).select('reference userId amountKes phone status receipt failureReason createdAt').sort({ createdAt: -1 }).limit(100).lean();
    res.set('Cache-Control', 'no-store');
    res.json({ deposits: rows });
  } catch (e) { next(e); }
});

router.get('/mine', async (req, res) => {
  const user = await currentUser(req, res);
  if (!user) return;
  const rows = await Deposit.find({ userId: String(user._id) })
    .select('reference amountKes bonusKes phone status receipt createdAt paidAt')
    .sort({ createdAt: -1 }).limit(30).lean();
  res.set('Cache-Control', 'no-store');
  return res.json({ deposits: rows, currency: 'KES' });
});

// HashPay posts payment.success only after M-Pesa settlement. Preserve and verify the
// exact request bytes captured by Express before trusting the signature.
router.post('/webhook', async (req, res) => {
  try {
    if (!validSignature(req.rawBody, req.get('x-hashpay-signature'))) {
      return res.status(401).send('Invalid signature');
    }
    const payload = req.body || {};
    if (payload.event !== 'payment.success' || String(payload.ResponseCode) !== '0') {
      // payment.failed (cancelled, wrong PIN, insufficient balance, no response): tell the customer why.
      const failRef = String(payload.TransactionReference || payload.reference || '');
      const failCheckout = String(payload.CheckoutRequestID || '');
      const query = /^CW[A-F0-9]{18}$/.test(failRef) ? { reference: failRef } : failCheckout ? { checkoutId: failCheckout } : null;
      if (query && String(payload.AccountID || '') === ACCOUNT_ID) {
        const pending = await Deposit.findOne(Object.assign({ status: 'pending' }, query));
        if (pending) {
          const reason = String(payload.ResultDesc || payload.ResponseDescription || payload.message || payload.reason || payload.ResultCode || '');
          pending.status = 'failed';
          pending.failureKind = reasonKind(reason);
          pending.failureReason = reason.slice(0, 200);
          await pending.save();
        }
      }
      return res.status(200).send('OK');
    }
    const accountId = String(payload.AccountID || '');
    const reference = String(payload.TransactionReference || '');
    const transactionId = String(payload.TransactionID || payload.TransactionReceipt || '');
    const amount = Number(payload.TransactionAmount);
    const phone = normalizePhone(payload.Msisdn);
    if (accountId !== ACCOUNT_ID || !/^CW[A-F0-9]{18}$/.test(reference) || !transactionId || !Number.isSafeInteger(amount) || !phone) {
      return res.status(200).send('REVIEW');
    }

    const deposit = await Deposit.findOne({ reference });
    if (!deposit) return res.status(200).send('NOMATCH');
    if (deposit.status === 'paid') return res.status(200).send('OK');
    if (deposit.accountId !== accountId || Number(deposit.amountKes) !== amount || deposit.phone !== phone ||
        (deposit.checkoutId && String(payload.CheckoutRequestID || '') !== deposit.checkoutId)) {
      deposit.status = 'review';
      deposit.failureReason = 'HashPay webhook did not match the pending deposit details.';
      await deposit.save();
      return res.status(200).send('REVIEW');
    }

    try {
      await ledger.transfer({
        reference: 'HASHPAY:' + transactionId,
        description: 'CoinWave HashPay M-Pesa deposit',
        asset: 'KES',
        amount: String(amount),
        from: { ownerType: 'platform', ownerId: 'hashpay-clearing', bucket: 'external_clearing' },
        to: { ownerType: 'user', ownerId: deposit.userId, bucket: 'available' },
        allowNegativeSource: true,
        metadata: { provider: 'HashPay', depositReference: reference, receipt: String(payload.TransactionReceipt || transactionId).slice(0, 80), phone }
      });
    } catch (error) {
      // A duplicate ledger reference means a previous webhook already posted it.
      const existing = await ledger.LedgerTransaction.findOne({ reference: 'HASHPAY:' + transactionId }).lean();
      if (!existing) throw error;
    }
    const bonus = await creditBonus(deposit, amount);
    if (bonus) deposit.bonusKes = String(bonus);
    deposit.status = 'paid';
    deposit.providerTransactionId = transactionId.slice(0, 120);
    deposit.receipt = String(payload.TransactionReceipt || transactionId).slice(0, 80);
    deposit.paidAt = new Date();
    await deposit.save();
    return res.status(200).send('OK');
  } catch (error) {
    console.error('CoinWave HashPay webhook error:', error.message);
    return res.status(500).send('Webhook processing failed');
  }
});

router.Deposit = Deposit;
router.creditBonus = creditBonus;
module.exports = router;
