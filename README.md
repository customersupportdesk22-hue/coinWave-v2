# CoinWave V2

CoinWave V2 is an Express and MongoDB application for exploring crypto market reference data, customer accounts, wallet ledger records, and manually reviewed buy/sell requests.

## Runtime

- Node.js 22 or newer
- MongoDB connection string
- HTTPS deployment recommended

## Environment variables

Copy `.env.example` to `.env` for local development and fill in your own values. Never commit real credentials.

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGO_URI` | Yes for accounts, wallet and orders | MongoDB connection string |
| `JWT_SECRET` | Yes for authentication | Random secret of at least 32 characters |
| `ADMIN_EMAIL` | Optional | Comma-separated super-admin email addresses |
| `SUPER_ADMIN_EMAIL` | Optional | Additional super-admin email addresses |
| `FINANCE_ADMIN_EMAIL` | Optional | Finance-admin email addresses |
| `SUPPORT_ADMIN_EMAIL` | Optional | Support-admin email addresses |
| `CORS_ORIGINS` | Optional | Comma-separated trusted frontend origins |
| `PORT` | No | Hosting platform port; defaults to 3000 |
| `HASHPAY_ACCOUNT_ID` | Required for M-Pesa deposits | Your HashPay merchant account ID |
| `HASHPAY_API_KEY` | Required for M-Pesa deposits | Private HashPay API key; server-side only |
| `HASHPAY_WEBHOOK_SECRET` | Required for M-Pesa deposits | Secret used to verify HashPay webhook signatures |
| `HASHPAY_MIN_DEPOSIT_KES` | No | Minimum deposit; defaults to KSh 855 |
| `HASHPAY_MAX_DEPOSIT_KES` | No | Maximum deposit; defaults to KSh 150,000 |
| `DEPOSIT_BONUS_KES` | No | Deposit bonus in KES; defaults to 200. Set 0 to turn off |
| `DEPOSIT_BONUS_MIN_KES` | No | Minimum deposit to earn the bonus; defaults to 855 |
| `WITHDRAW_TRADE_MULTIPLIER` | No | Multiple of qualifying deposits (deposit + bonus) a customer must trade before withdrawing; defaults to 1. Set 0 to turn off |
| `WITHDRAW_TRADE_SCOPE` | No | `bonus` (default) applies to deposits that earned a bonus; `all` applies to every deposit |
| `TIERS_JSON` | No | Account levels and daily withdrawal limits as JSON; defaults to Starter, Silver, Gold, Platinum and Diamond |
| `DEPOSIT_BONUS_ONCE` | No | `true` (default) gives the bonus once per customer; `false` gives it on every qualifying deposit |

## Run locally

```bash
npm install
npm run check
npm start
```

## Market data

The server tries CoinGecko, CoinPaprika and CryptoCompare first. A Binance public spot 24-hour ticker is used only as a last-resort display feed. Binance's ticker does not provide market capitalisation, so CoinWave leaves `marketCap` as `null` and uses the actual 24-hour quote volume to order that fallback list. Prices and volumes are reference data, not executable exchange quotes.

The public market endpoint is `GET /api/markets`. The health endpoint is `GET /api/health`.

## Trading and custody safety

- Buy/sell requests are configured for manual review by default.
- Automatic execution must remain disabled until a verified exchange/custody provider, settlement process, reconciliation and operational controls are integrated.
- Market prices are not proof of payment or proof of asset delivery.
- Do not manually credit customer balances without verified settlement evidence and a recorded ledger operation.
- Keep MongoDB backups and restrict admin email environment variables to trusted operators.

## Deployment notes

Set the environment variables in your hosting dashboard, deploy from the repository's intended branch, then verify `/api/health` and `/api/markets`. Do not put secrets in frontend files, GitHub commits, or public asset directories.


## HashPay M-Pesa deposits

- Customer deposit page: `/deposit`.
- HashPay STK initiation is handled server-side by `deposits.js`; the API key is never sent to the browser.
- Configure the HashPay webhook URL as `https://YOUR-DOMAIN/api/deposits/webhook`.
- The webhook signature must match the raw request body using the configured `HASHPAY_WEBHOOK_SECRET`.
- Customer KES wallet balances are credited only after a matching `payment.success` webhook, including the expected account, reference, amount, phone number and checkout ID.
- HashPay credentials must be entered in the hosting provider's environment settings, never committed to GitHub.
- Do not enable real customer deposits until the HashPay merchant account, webhook delivery and required financial/legal approvals have been verified.
