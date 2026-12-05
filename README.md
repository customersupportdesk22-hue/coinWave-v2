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
