'use strict';

const express = require('express');
const mongoose = require('mongoose');
const crypto = require('crypto');
const auth = require('./auth');
const ledger = require('./ledger');

const router = express.Router();
const MIN_DEPOSIT = Number(process.env.HASHPAY_MIN_DEPOSIT_KES) || 100;
const MAX_DEPOSIT = Number(process.env.HASHPAY_MAX_DEPOSIT_KES) || 100000;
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
  providerTransactionId: { type: String, default: '', unique: true, sparse: true },
  receipt: { type: String, default: '' },
  status: { type: String, enum: ['initiating', 'pending', 'paid', 'failed', 'review'], default: 'initiating', index: true },
  paidAt: Date,
  failureReason: String
}, { timestamps: true });

const Deposit = mongoose.models.CWDeposit || mongoose.model('CWDeposit', depositSchema);

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return '254' + digits.slice(1);
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  return '';
}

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

router.get('/mine', async (req, res) => {
  const user = await currentUser(req, res);
  if (!user) return;
  const rows = await Deposit.find({ userId: String(user._id) })
    .select('reference amountKes phone status receipt createdAt paidAt')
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
module.exports = router;
