# SmartFinance — Demo Personal Finance Dashboard

**SmartFinance** is a SQL-first personal finance tracker built with **Node.js**, **Express**, **SQLite (`sql.js`)**, **Chart.js**, optional **Valkey/Redis caching**, and optional **Groq/Gemini AI insights**.

> **Demo-Only Boundaries:** This application runs with a single synthetic demo user (`Irfan`, `user_id = 1`) and 6 months of seeded sample student transactions (`seed.sql`). It does **not** connect to real bank accounts, UPI providers, or multi-user authentication.

---

## Quick Start

```bash
git clone https://github.com/svrkishore-glitch/SMART-FINANCE-.git
cd SMART-FINANCE-
npm install
cp .env.example .env   # Optional: leave AI keys blank to run core finance features offline
npm start
```

Open `http://localhost:3000`. On first run, `database.js` creates `smartfinance.db` from `schema.sql` and seeds synthetic demo data from `seed.sql`.

---

## Features

- **Transactions & Filtering:** Create, edit, delete, paginate, and filter income/expense entries by month and category.
- **Integer Paise Storage:** Financial amounts are stored canonically in integer paise (`amount_paise`) with an idempotent, backup-first migration from legacy `REAL` databases to avoid floating-point rounding drift.
- **Budgets & Health Alerts:** Monthly per-category budgets with `healthy` / `warning` / `critical` / `exceeded` status tracking.
- **Analytics:** Monthly income/expense/savings summaries, 6-month trends, and category breakdowns rendered with Chart.js.
- **Optional Valkey Caching:** Transparently caches read endpoints when a Valkey/Redis server is reachable and degrades gracefully when offline.
- **Optional AI Insights:** Categorization, receipt OCR, budget predictions, spending roast, and chat advisor (disabled cleanly with `503` when keys are not configured).

---

## External AI Data Disclosure

AI features are **strictly optional** and disabled unless `GROQ_API_KEY` or `GEMINI_API_KEY` is configured in `.env`:

- **Groq (`GROQ_API_KEY`):** `/api/chat`, `/api/roast`, and `/api/predict-alerts` send aggregated monthly summary totals, category breakdowns, budget status, and the user's display name (`Irfan`) plus chat prompt text to Groq's API.
- **Google Gemini (`GEMINI_API_KEY`):** `/api/suggest-category` sends the transaction description string and category names; `/api/ocr-receipt` sends the uploaded image buffer to Gemini for field extraction.

Do not enter sensitive personal or real banking information into demo deployments.

---

## Architecture

```text
SMART-FINANCE-/
├── server.js               Express bootstrap, static serving, and error middleware
├── database.js             sql.js engine, integer paise helpers, backup & migration
├── valkey.js               Optional Valkey/Redis cache client
├── schema.sql              Normalized SQLite tables, indexes, and views
├── seed.sql                Synthetic 6-month student demo dataset
├── routes/
│   ├── transactions.js     /api/categories, /api/transactions*, /api/recent-transactions
│   ├── budgets.js          /api/budgets*, /api/budget-health, /api/recurring*
│   ├── analytics.js        /api/summary, /api/trend, /api/category-*
│   ├── ai.js               Optional Groq & Gemini routes
│   └── system.js           /health, /api/user, /api/settings, /api/notifications, /api/cache/*
├── utils/response.js       Shared response, validation, and cache-invalidation helpers
├── public/                 Frontend HTML, CSS, vanilla JS, and Chart.js visualizations
└── tests/api.test.js       Isolated temporary-DB API & migration tests
```

---

## Testing

Run the automated integration and migration test suite (uses an isolated temporary SQLite database in `os.tmpdir()` with Valkey disabled):

```bash
npm test
```
