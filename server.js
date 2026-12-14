'use strict';

require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');

const app = express();

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

const PORT = Number(process.env.PORT) || 3000;
const CACHE_MS = 60 * 1000;
const API_TIMEOUT_MS = 12000;
const ROOT = __dirname;

const allowedOrigins = new Set(
  String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
    .map(value => {
      try {
        return new URL(value).origin;
      } catch {
        return null;
      }
    })
    .filter(Boolean)
);

// --------------------------------------------------
// SECURITY HEADERS
// --------------------------------------------------

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));

// --------------------------------------------------
// CORS
// --------------------------------------------------

const corsOptions = {
  origin(origin, callback) {
    // Same-origin requests and non-browser clients do not need
    // an Access-Control-Allow-Origin response header.
    if (!origin) {
      return callback(null, false);
    }

    let normalized;

    try {
      normalized = new URL(origin).origin;
    } catch {
      return callback(null, false);
    }

    return callback(null, allowedOrigins.has(normalized));
  },

  credentials: true,

  methods: [
    'GET',
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    'OPTIONS'
  ],

  // Idempotency-Key is required by the order-creation API.
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'Idempotency-Key',
    'X-Request-ID'
  ],

  exposedHeaders: [
    'X-RateLimit-Limit',
    'X-RateLimit-Remaining',
    'X-Market-Data-Stale'
  ],

  optionsSuccessStatus: 204
};

app.use(cors(corsOptions));

// --------------------------------------------------
// BROWSER ORIGIN PROTECTION
// --------------------------------------------------

const unsafeMethods = new Set([
  'POST',
  'PUT',
  'PATCH',
  'DELETE'
]);

function isTrustedOrigin(origin, req) {
  if (!origin || origin === 'null') {
    return false;
  }

  let normalized;

  try {
    normalized = new URL(origin).origin;
  } catch {
    return false;
  }

  const ownOrigin = `${req.protocol}://${req.get('host')}`;

  return normalized === ownOrigin || allowedOrigins.has(normalized);
}

app.use((req, res, next) => {
  if (!unsafeMethods.has(req.method)) {
    return next();
  }

  const origin = req.get('origin');

  if (origin) {
    if (!isTrustedOrigin(origin, req)) {
      return res.status(403).json({
        error: 'Request origin is not allowed.'
      });
    }

    return next();
  }

  // Server-to-server requests without Origin are allowed.
  // If a Referer is supplied, validate it as an additional check.
  const referer = req.get('referer');

  if (referer && !isTrustedOrigin(referer, req)) {
    return res.status(403).json({
      error: 'Request origin is not allowed.'
    });
  }

  return next();
});

// --------------------------------------------------
// REQUEST BODY
// --------------------------------------------------

app.use(express.json({
  limit: '1mb',
  strict: true,
  verify(req, res, buffer) {
    req.rawBody = Buffer.from(buffer);
  }
}));

app.use(express.urlencoded({
  extended: false,
  limit: '100kb'
}));

// --------------------------------------------------
// PUBLIC WEBSITE PAGES
// --------------------------------------------------

function sendFirst(res, candidates, noStore = false) {
  for (const candidate of candidates) {
    const filePath = path.resolve(ROOT, candidate);

    if (
      path.dirname(filePath) !== ROOT &&
      !filePath.startsWith(ROOT + path.sep)
    ) {
      continue;
    }

    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        if (noStore) {
          res.set('Cache-Control', 'no-store');
        }

        return res.sendFile(filePath);
      }
    } catch (error) {
      console.error('Static page check failed:', error.message);
    }
  }

  return res.status(404).send('Page not found');
}

app.get('/', async (req, res) => {
  // Keep authenticated customers inside their account workspace.
  const user = await authRoutes.authUser(req).catch(() => null);
  if (user) {
    return res.redirect(authRoutes.isAdmin(user) ? '/admin' : '/trade');
  }
  return sendFirst(res, ['index.html'], true);
});

app.get(['/login', '/signup'], (req, res) => {
  sendFirst(res, ['account.html'], true);
});

app.get('/dashboard', (req, res) => {
  return res.redirect('/trade');
});

app.get('/wallet', (req, res) => {
  sendFirst(res, ['wallet.html'], true);
});

app.get('/activity', (req, res) => {
  sendFirst(res, ['activity.html'], true);
});

app.get('/profile', (req, res) => {
  sendFirst(res, ['profile.html'], true);
});

app.get('/chat', (req, res) => {
  sendFirst(res, ['chat.html'], true);
});

app.get('/banks.js', (req, res) => {
  sendFirst(res, ['banks.js']);
});

app.get('/withdraw', (req, res) => {
  sendFirst(res, ['withdraw.html'], true);
});

app.get('/trade', (req, res) => {
  sendFirst(res, ['trade.html'], true);
});

app.get('/order', (req, res) => {
  sendFirst(res, ['order.html'], true);
});

app.get('/deposit', (req, res) => {
  sendFirst(res, ['deposit.html'], true);
});

app.get('/admin', (req, res) => {
  sendFirst(res, ['admin.html'], true);
});

app.get('/terms', (req, res) => {
  sendFirst(res, ['terms.html'], true);
});

app.get('/privacy', (req, res) => {
  sendFirst(res, ['privacy.html'], true);
});

// --------------------------------------------------
// ASSET AND DISCOVER DETAIL PAGES
// --------------------------------------------------
// The frontend opens individual asset details at /asset?symbol=BTC
// and dedicated Discover pages at /discover/:page. These routes serve
// separate page files; they do not turn the homepage cards into modals.
app.get('/markets', (req, res) => {
  res.set('Cache-Control', 'no-store');
  return sendFirst(res, ['markets.html'], true);
});

app.get('/asset', (req, res) => {
  const symbol = String(req.query.symbol || '').trim().toUpperCase();

  if (!/^[A-Z0-9]{1,15}$/.test(symbol)) {
    return res.status(400).send('A valid asset symbol is required.');
  }

  res.set('Cache-Control', 'no-store');
  return sendFirst(res, ['asset.html'], true);
});

// Canonical Discover slugs used by discover.html, plus legacy aliases
// retained so existing bookmarks and older homepage links keep working.
const discoverPages = new Set([
  'explore-markets',
  'buy-sell-crypto',
  'security-protection',
  'transaction-process',
  'account-verification',
  'customer-support',
  'markets',
  'buy-sell',
  'security',
  'transactions',
  'account',
  'support'
]);

// The Discover overview is served at /discover. Individual sections
// are served by the same page shell and selected by their URL slug.
app.get('/discover', (req, res) => {
  res.set('Cache-Control', 'no-store');
  return sendFirst(res, ['discover.html'], true);
});

app.get('/discover/:page', (req, res) => {
  const page = String(req.params.page || '').toLowerCase();

  if (!discoverPages.has(page)) {
    return res.status(404).send('Discover page not found.');
  }

  res.set('Cache-Control', 'no-store');
  return sendFirst(res, ['discover.html'], true);
});

// --------------------------------------------------
// EXPLICIT PUBLIC CSS AND JAVASCRIPT
// --------------------------------------------------

app.get(['/style.css', '/css/style.css'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  sendFirst(res, ['style.css', 'css/style.css']);
});

app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(require('path').join(__dirname, 'sw.js'));
});

app.get(['/ui.js', '/theme.css'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  sendFirst(res, [req.path.slice(1)]);
});

app.get(['/app.js', '/js/app.js'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  sendFirst(res, ['app.js', 'js/app.js']);
});

app.get('/coinwave-banner.png', (req, res) => {
  sendFirst(res, ['coinwave-banner.png']);
});

// Only place public files in this dedicated folder.
// Never place server code, .env files, or private keys here.
const assetsDirectory = path.join(ROOT, 'assets');

if (fs.existsSync(assetsDirectory)) {
  app.use('/assets', express.static(assetsDirectory, {
    dotfiles: 'deny',
    index: false,
    fallthrough: true,
    redirect: false,
    maxAge: '1h'
  }));
}

// --------------------------------------------------
// DATABASE STATUS
// --------------------------------------------------

let dbState = process.env.MONGO_URI ? 'connecting' : 'not_configured';

mongoose.connection.on('connected', () => {
  dbState = 'connected';
  console.log('MongoDB connected');
});

mongoose.connection.on('disconnected', () => {
  dbState = 'disconnected';
  console.warn('MongoDB disconnected');
});

mongoose.connection.on('error', error => {
  dbState = 'error';
  console.error('MongoDB error:', error.message);
});

function requireDatabase(req, res, next) {
  if (mongoose.connection.readyState === 1) {
    return next();
  }

  return res.status(503).json({
    error: 'Database is temporarily unavailable. Please try again shortly.',
    database: dbState
  });
}

app.get('/api/health', (req, res) => {
  res.set('Cache-Control', 'no-store');

  const healthy = mongoose.connection.readyState === 1;

  return res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    database: dbState,
    timestamp: new Date().toISOString()
  });
});

// --------------------------------------------------
// API ROUTES
// --------------------------------------------------

// Do not let Mongoose buffer protected API requests while the
// database is disconnected or still connecting.
const authRoutes = require('./auth');
const ledger = require('./ledger');
app.use('/api/auth', requireDatabase, authRoutes);

// Trading configuration is shared with the order engine; market prices stay in USD
// internally and are converted to KES for customer-facing wallet valuations.
const ordersRoutes = require('./orders');

// Authenticated, read-only customer wallet summary. Balances are sourced
// from the double-entry ledger; KES estimates use the administrator-verified rate.
app.get('/api/wallet/me', requireDatabase, async (req, res, next) => {
  const customer = await authRoutes.authUser(req).catch(() => null);
  if (!customer) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  if (customer.accountStatus === 'suspended') {
    return res.status(403).json({ error: 'This account is suspended.' });
  }
  req.user = customer;
  try {
    const userId = String(req.user._id || req.user.id);
    const accounts = await ledger.Account.find({
      ownerType: 'user',
      ownerId: userId,
      bucket: { $in: ['available', 'locked'] }
    }).select('asset bucket balanceUnits').sort({ asset: 1, bucket: 1 }).lean();

    // Populate prices on the first wallet request when the market cache is empty.
    if ((!cache.data || !cache.data.length) && !marketRequest) {
      marketRequest = refreshMarkets().finally(() => {
        marketRequest = null;
      });
    }
    if (marketRequest) {
      try { await marketRequest; } catch (marketError) {
        console.warn('Wallet valuation market data unavailable:', marketError.message);
      }
    }

    const markets = Array.isArray(cache.data) ? cache.data : [];
    const prices = new Map(markets.map(coin => [String(coin.symbol || '').toUpperCase(), numberOrNull(coin.price)]));
    const tradingConfigDoc = await ordersRoutes.TradingConfig.findOne({ key: 'trading' }).lean();
    const kesPerUsd = Number((tradingConfigDoc && tradingConfigDoc.value && tradingConfigDoc.value.kesPerUsd) || (process.env.KES_PER_USD || '130.16'));
    const validKesRate = Number.isFinite(kesPerUsd) && kesPerUsd > 0 ? kesPerUsd : null;
    const grouped = new Map();

    for (const account of accounts) {
      const asset = String(account.asset || '').toUpperCase();
      if (!asset) continue;
      if (!grouped.has(asset)) {
        const priceUsd = prices.get(asset) ?? null;
        grouped.set(asset, {
          asset,
          available: '0',
          locked: '0',
          priceKes: priceUsd !== null && validKesRate !== null ? String(priceUsd * validKesRate) : null
        });
      }
      const item = grouped.get(asset);
      const amount = ledger.fromUnits(String(account.balanceUnits || '0'));
      item[account.bucket] = amount;
    }

    res.set('Cache-Control', 'no-store');
    return res.json({ balances: Array.from(grouped.values()), currency: 'KES', kesPerUsd: validKesRate, asOf: new Date().toISOString() });
  } catch (error) {
    return next(error);
  }
});
app.use('/api/deposits', requireDatabase, require('./deposits'));
app.use('/api/admin', requireDatabase, require('./admin'));
app.use('/api/orders', requireDatabase, ordersRoutes);
app.use('/api/chat', requireDatabase, require('./chat'));
app.use('/api/alerts', requireDatabase, require('./alerts'));
app.use('/api/withdrawals', requireDatabase, require('./withdrawals'));

// --------------------------------------------------
// MARKET DATA CACHE
// --------------------------------------------------

let cache = {
  time: 0,
  data: null
};

let marketRequest = null;

// --------------------------------------------------
// MARKET REQUEST RATE LIMIT
// --------------------------------------------------

const marketLimits = new Map();
const MARKET_WINDOW_MS = 60 * 1000;
const MARKET_MAX_REQUESTS = 60;

function marketRateLimit(req, res, next) {
  const now = Date.now();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';

  let record = marketLimits.get(ip);

  if (!record || now - record.start >= MARKET_WINDOW_MS) {
    record = {
      start: now,
      count: 0
    };
  }

  record.count += 1;
  marketLimits.set(ip, record);

  if (marketLimits.size > 10000) {
    for (const [key, value] of marketLimits) {
      if (now - value.start >= MARKET_WINDOW_MS) {
        marketLimits.delete(key);
      }
    }
  }

  res.set('X-RateLimit-Limit', String(MARKET_MAX_REQUESTS));
  res.set(
    'X-RateLimit-Remaining',
    String(Math.max(0, MARKET_MAX_REQUESTS - record.count))
  );

  if (record.count > MARKET_MAX_REQUESTS) {
    res.set(
      'Retry-After',
      String(Math.max(
        1,
        Math.ceil((record.start + MARKET_WINDOW_MS - now) / 1000)
      ))
    );

    return res.status(429).json({
      error: 'Too many market requests. Please try again shortly.'
    });
  }

  return next();
}

// --------------------------------------------------
// FETCH JSON WITH TIMEOUT
// Requires Node.js 18 or newer.
// --------------------------------------------------

async function fetchJson(url) {
  if (typeof fetch !== 'function' || typeof AbortController !== 'function') {
    throw new Error('This server requires Node.js 18 or newer.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        accept: 'application/json'
      }
    });

    if (!response.ok) {
      throw new Error(`Market provider returned status ${response.status}`);
    }

    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// --------------------------------------------------
// MARKET DATA VALIDATION
// --------------------------------------------------

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sortByMarketCap(data) {
  if (!Array.isArray(data)) {
    return [];
  }

  return data
    .filter(coin => {
      const symbol = String(coin?.symbol || '').toUpperCase();
      const price = numberOrNull(coin?.price);
      const marketCap = numberOrNull(coin?.marketCap);
      const volume24h = numberOrNull(coin?.volume24h);

      // Market-cap providers must supply a real cap. Exchange fallback
      // data may omit market cap, but must supply a real traded volume.
      return (
        /^[A-Z0-9]{1,15}$/.test(symbol) &&
        price !== null &&
        price > 0 &&
        ((marketCap !== null && marketCap >= 0) ||
          (volume24h !== null && volume24h > 0))
      );
    })
    .sort((a, b) => {
      const aCap = numberOrNull(a.marketCap);
      const bCap = numberOrNull(b.marketCap);
      if (aCap !== null && bCap !== null) return bCap - aCap;
      return (numberOrNull(b.volume24h) || 0) - (numberOrNull(a.volume24h) || 0);
    })
    .map((coin, index) => ({
      ...coin,
      rank: index + 1
    }));
}

// --------------------------------------------------
// PRIMARY MARKET SOURCE: COINGECKO
// --------------------------------------------------

async function fromCoinGecko() {
  const url =
    'https://api.coingecko.com/api/v3/coins/markets' +
    '?vs_currency=usd' +
    '&order=market_cap_desc' +
    '&per_page=100' +
    '&page=1' +
    '&price_change_percentage=24h';

  const raw = await fetchJson(url);

  if (!Array.isArray(raw)) {
    throw new Error('Invalid CoinGecko response');
  }

  const data = raw.map(coin => ({
    rank: numberOrNull(coin.market_cap_rank),
    name: String(coin.name || ''),
    symbol: String(coin.symbol || '').toUpperCase(),
    image: coin.image || null,
    price: numberOrNull(coin.current_price),
    change24h: numberOrNull(coin.price_change_percentage_24h),
    volume24h: numberOrNull(coin.total_volume),
    marketCap: numberOrNull(coin.market_cap)
  }));

  return sortByMarketCap(data);
}

// --------------------------------------------------
// BACKUP MARKET SOURCE: COINPAPRIKA
// --------------------------------------------------

async function fromCoinPaprika() {
  const raw = await fetchJson(
    'https://api.coinpaprika.com/v1/tickers?quotes=USD'
  );

  if (!Array.isArray(raw)) {
    throw new Error('Invalid CoinPaprika response');
  }

  const data = raw
    .filter(coin =>
      Number(coin.rank) > 0 &&
      Number(coin.rank) <= 100
    )
    .map(coin => {
      const usd = coin.quotes?.USD || {};

      return {
        rank: numberOrNull(coin.rank),
        name: String(coin.name || ''),
        symbol: String(coin.symbol || '').toUpperCase(),
        image:
          'https://static.coinpaprika.com/coin/' +
          encodeURIComponent(String(coin.id || '')) +
          '/logo.png',
        price: numberOrNull(usd.price),
        change24h: numberOrNull(usd.percent_change_24h),
        volume24h: numberOrNull(usd.volume_24h),
        marketCap: numberOrNull(usd.market_cap)
      };
    });

  return sortByMarketCap(data);
}

// THIRD MARKET SOURCE: CRYPTOCOMPARE
// --------------------------------------------------
async function fromCryptoCompare() {
  const raw = await fetchJson('https://min-api.cryptocompare.com/data/top/mktcapfull?limit=100&tsym=USD');
  if (!raw || !Array.isArray(raw.Data)) throw new Error('Invalid CryptoCompare response');
  const data = raw.Data.map(item => {
    const info = item.CoinInfo || {};
    const usd = item.RAW && item.RAW.USD || {};
    return {
      rank: numberOrNull(info.SortOrder),
      name: String(info.FullName || info.Name || ''),
      symbol: String(info.Name || '').toUpperCase(),
      image: info.ImageUrl ? 'https://www.cryptocompare.com' + info.ImageUrl : null,
      price: numberOrNull(usd.PRICE),
      change24h: numberOrNull(usd.CHANGEPCT24HOUR),
      volume24h: numberOrNull(usd.VOLUME24HOURTO),
      marketCap: numberOrNull(usd.MKTCAP)
    };
  });
  return sortByMarketCap(data);
}

// --------------------------------------------------
// LAST-RESORT MARKET SOURCE: BINANCE SPOT 24H TICKERS
// Binance does not provide market capitalisation in this endpoint.
// Keep marketCap null; use actual 24h quote volume only to order this
// fallback list. Never manufacture market-cap or volume values.
// --------------------------------------------------
async function fromBinance() {
  const raw = await fetchJson('https://api.binance.com/api/v3/ticker/24hr');

  if (!Array.isArray(raw)) {
    throw new Error('Invalid Binance ticker response');
  }

  const excluded = /(UP|DOWN|BULL|BEAR|[235]L|[235]S)$/;
  const data = raw
    .filter(item => {
      const pair = String(item.symbol || '').toUpperCase();
      const base = pair.endsWith('USDT') ? pair.slice(0, -4) : '';
      return (
        base &&
        /^[A-Z0-9]{2,15}$/.test(base) &&
        !excluded.test(base) &&
        numberOrNull(item.lastPrice) > 0 &&
        numberOrNull(item.quoteVolume) > 0
      );
    })
    .map(item => {
      const symbol = String(item.symbol).toUpperCase().slice(0, -4);
      return {
        rank: null,
        name: symbol,
        symbol,
        image: null,
        price: numberOrNull(item.lastPrice),
        change24h: numberOrNull(item.priceChangePercent),
        volume24h: numberOrNull(item.quoteVolume),
        marketCap: null,
        marketSource: 'Binance spot 24h ticker'
      };
    });

  return sortByMarketCap(data).slice(0, 100);
}

// --------------------------------------------------
// MARKET DATA REFRESH
// --------------------------------------------------

async function refreshMarkets() {
  const sources = [
    { name: 'CoinGecko', getData: fromCoinGecko },
    { name: 'CoinPaprika', getData: fromCoinPaprika },
    { name: 'CryptoCompare', getData: fromCryptoCompare },
    { name: 'Binance spot ticker', getData: fromBinance }
  ];

  for (const source of sources) {
    try {
      const data = await source.getData();

      if (!Array.isArray(data) || data.length === 0) {
        throw new Error('No valid market data returned');
      }

      cache = {
        time: Date.now(),
        data
      };

      console.log(`${source.name} market data updated`);
      return data;
    } catch (error) {
      console.error(
        `${source.name} market error:`,
        error.name === 'AbortError' ? 'Request timed out' : error.message
      );
    }
  }

  if (cache.data && cache.data.length > 0) {
    console.warn('Using previously cached market data');
    return cache.data;
  }

  throw new Error('Market data is temporarily unavailable');
}

// Keep order quotes aligned with the same market feed used by the homepage.
ordersRoutes.setMarketPriceProvider(async asset => {
  try {
    const r = await fetch(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${encodeURIComponent(String(asset).toUpperCase())}USDT`, { signal: AbortSignal.timeout(3000) });
    const p = r.ok ? Number((await r.json()).price) : 0;
    if (p > 0) return { priceUsd: String(p), source: 'binance' };
  } catch (e) { /* fall back to the market feed below */ }
  if (!cache.data || !cache.data.length || Date.now() - cache.time >= CACHE_MS) {
    if (!marketRequest) {
      marketRequest = refreshMarkets().finally(() => { marketRequest = null; });
    }
    await marketRequest;
  }
  const coin = (cache.data || []).find(item => String(item.symbol || '').toUpperCase() === String(asset || '').toUpperCase());
  if (!coin || !numberOrNull(coin.price) || numberOrNull(coin.price) <= 0) return null;
  return { priceUsd: String(coin.price), source: 'CoinWave aggregated market feed' };
});

// --------------------------------------------------
// MARKET API
// --------------------------------------------------

async function marketDataWithKesPrices(data) {
  const configDoc = await ordersRoutes.TradingConfig.findOne({ key: 'trading' }).lean();
  const rate = Number((configDoc && configDoc.value && configDoc.value.kesPerUsd) || (process.env.KES_PER_USD || '130.16'));
  const validRate = Number.isFinite(rate) && rate > 0 ? rate : null;
  return (Array.isArray(data) ? data : []).map(coin => ({
    ...coin,
    priceKes: validRate !== null && numberOrNull(coin.price) !== null
      ? numberOrNull(coin.price) * validRate
      : null,
    volume24hKes: validRate !== null && numberOrNull(coin.volume24h) !== null
      ? numberOrNull(coin.volume24h) * validRate
      : null,
    marketCapKes: validRate !== null && numberOrNull(coin.marketCap) !== null
      ? numberOrNull(coin.marketCap) * validRate
      : null,
    image: coin.image || `https://bin.bnbstatic.com/static/assets/logos/${encodeURIComponent(String(coin.symbol || '').toUpperCase())}.png`
  }));
}

app.get('/api/markets', marketRateLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');

  if (cache.data && Date.now() - cache.time < CACHE_MS) {
    try { return res.json(await marketDataWithKesPrices(cache.data)); }
    catch (error) { return res.status(503).json({ error: 'KES market conversion is temporarily unavailable.' }); }
  }

  try {
    if (!marketRequest) {
      marketRequest = refreshMarkets().finally(() => {
        marketRequest = null;
      });
    }

    const data = await marketRequest;

    if (cache.time && Date.now() - cache.time >= CACHE_MS) {
      res.set('X-Market-Data-Stale', 'true');
    }

    return res.json(await marketDataWithKesPrices(data));
  } catch (error) {
    console.error('Market API error:', error.message);

    return res.status(503).json({
      error: 'Market data is temporarily unavailable.',
      message: 'Please try again shortly.'
    });
  }
});

// --------------------------------------------------
// API NOT FOUND
// --------------------------------------------------

app.use('/api', (req, res) => {
  res.status(404).json({
    error: 'API endpoint not found.'
  });
});

// --------------------------------------------------
// GLOBAL ERROR HANDLER
// --------------------------------------------------

app.use((error, req, res, next) => {
  console.error('CoinWave server error:', error.message);

  if (res.headersSent) {
    return next(error);
  }

  if (error?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Request body is too large.'
    });
  }

  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: 'Invalid JSON request.'
    });
  }

  if (error?.name === 'ValidationError') {
    return res.status(400).json({
      error: 'Submitted information is invalid.'
    });
  }

  return res.status(500).json({
    error: 'A server error occurred. Please try again.'
  });
});

// --------------------------------------------------
// DATABASE AND SERVER STARTUP
// --------------------------------------------------

async function startServer() {
  if (process.env.MONGO_URI) {
    try {
      await mongoose.connect(process.env.MONGO_URI, {
        serverSelectionTimeoutMS: 10000
      });

      dbState = 'connected';
      console.log('MongoDB connection established');
    } catch (error) {
      dbState = 'error';
      console.error('MongoDB connection failed:', error.message);

      // Keep public pages and market data available.
      // Database-dependent APIs return HTTP 503 until connected.
    }
  } else {
    dbState = 'not_configured';
    console.error('MONGO_URI is not configured');
  }

  const server = app.listen(PORT, () => {
    console.log(`CoinWave v2 running on port ${PORT}`);
  });

  server.requestTimeout = 30000;
  server.headersTimeout = 35000;
  server.keepAliveTimeout = 5000;

  return server;
}

startServer().catch(error => {
  console.error('CoinWave startup error:', error.message);
  process.exit(1);
});

module.exports = app;
