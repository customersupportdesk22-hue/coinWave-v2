'use strict';
// Account levels. A customer's level comes from the total they have deposited (paid deposits, bonus excluded).
// Each level has a daily withdrawal limit. Edit DEFAULT_TIERS, or set TIERS_JSON in the environment, e.g.
// TIERS_JSON=[{"name":"Starter","minDepositKes":0,"dailyLimitKes":30000},{"name":"Silver","minDepositKes":50000,"dailyLimitKes":75000}]
const mongoose = require('mongoose');

const DEFAULT_TIERS = [
  { name: 'Starter', minDepositKes: 0, dailyLimitKes: 15000 },       // anyone who has made the KSh 855 minimum deposit
  { name: 'Silver', minDepositKes: 10000, dailyLimitKes: 40000 },
  { name: 'Gold', minDepositKes: 50000, dailyLimitKes: 100000 },
  { name: 'Platinum', minDepositKes: 250000, dailyLimitKes: 200000 },
  { name: 'Diamond', minDepositKes: 1000000, dailyLimitKes: 500000 }
];

function loadTiers() {
  try {
    if (process.env.TIERS_JSON) {
      const list = JSON.parse(process.env.TIERS_JSON);
      const ok = Array.isArray(list) && list.length && list.every(t => t && typeof t.name === 'string' && t.name.trim() &&
        Number.isFinite(+t.minDepositKes) && +t.minDepositKes >= 0 && Number.isFinite(+t.dailyLimitKes) && +t.dailyLimitKes > 0);
      if (ok) {
        const tiers = list.map(t => ({ name: t.name.trim().slice(0, 24), minDepositKes: Math.floor(+t.minDepositKes), dailyLimitKes: Math.floor(+t.dailyLimitKes) }))
          .sort((a, b) => a.minDepositKes - b.minDepositKes);
        tiers[0].minDepositKes = 0; // everyone starts at the first level
        return tiers;
      }
      console.error('TIERS_JSON is invalid; using default account levels.');
    }
  } catch (e) { console.error('TIERS_JSON could not be read; using default account levels.'); }
  return DEFAULT_TIERS;
}
const TIERS = loadTiers();

// Kenya has no daylight saving: the limit resets at midnight East Africa Time (UTC+3).
function startOfDayEAT(now = Date.now()) {
  const offset = 3 * 3600 * 1000, day = 24 * 3600 * 1000;
  return new Date(Math.floor((now + offset) / day) * day - offset);
}

function tierFor(depositedKes) {
  let index = 0;
  TIERS.forEach((t, i) => { if (depositedKes >= t.minDepositKes) index = i; });
  return index;
}

async function summary(userId) {
  const Deposit = require('./deposits').Deposit;
  const W = mongoose.models.CWWithdrawal;
  const since = startOfDayEAT();
  const [deposits, today] = await Promise.all([
    Deposit.find({ userId, status: 'paid' }).select('amountKes').limit(10000).lean(),
    W ? W.find({ userId, status: { $in: ['pending', 'paid'] }, createdAt: { $gte: since } }).select('amountKes').lean() : []
  ]);
  const depositedKes = Math.floor(deposits.reduce((t, d) => t + (Number(d.amountKes) || 0), 0));
  const usedTodayKes = Math.floor(today.reduce((t, w) => t + (Number(w.amountKes) || 0), 0));
  const index = tierFor(depositedKes), tier = TIERS[index], next = TIERS[index + 1] || null;
  return {
    level: index + 1,
    tier: tier.name,
    depositedKes,
    startKes: Number(process.env.HASHPAY_MIN_DEPOSIT_KES) || 855,
    dailyLimitKes: tier.dailyLimitKes,
    usedTodayKes,
    remainingTodayKes: Math.max(0, tier.dailyLimitKes - usedTodayKes),
    resetsAt: new Date(startOfDayEAT().getTime() + 24 * 3600 * 1000).toISOString(),
    next: next ? { tier: next.name, level: index + 2, minDepositKes: next.minDepositKes, moreKes: Math.max(0, next.minDepositKes - depositedKes), dailyLimitKes: next.dailyLimitKes } : null,
    tiers: TIERS.map((t, i) => ({ level: i + 1, tier: t.name, minDepositKes: t.minDepositKes, dailyLimitKes: t.dailyLimitKes }))
  };
}

module.exports = { summary, tierFor, startOfDayEAT, TIERS };
