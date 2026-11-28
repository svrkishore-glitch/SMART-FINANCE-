process.env.NODE_ENV = 'test';
process.env.SKIP_VALKEY = 'true';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const initSqlJs = require('sql.js');

const { startServer } = require('../server');
const database = require('../database');

let server;
let baseUrl;
let tmpDir;

test.before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartfinance-test-'));
    const dbPath = path.join(tmpDir, 'test.db');
    server = await startServer({ dbPath, port: 0 });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
    if (server) {
        await new Promise((resolve) => server.close(resolve));
    }
    database.closeDatabase();
    if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

async function request(method, urlPath, body) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    return { status: res.status, json };
}

test('GET /health reports healthy demo mode and connected database', async () => {
    const res = await request('GET', '/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'healthy');
    assert.equal(res.json.demoMode, true);
    assert.equal(res.json.database, 'connected');
});

test('GET /api/transactions filters by month and category and paginates', async () => {
    const res = await request('GET', '/api/transactions?month=2026-01&category_id=14&page=1&limit=5');
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.equal(res.json.data.transactions.length, 1);
    assert.equal(res.json.data.transactions[0].amount, 2500);
});

test('Transaction CRUD lifecycle + integer paise accuracy (0.10 + 0.20 = 0.30)', async () => {
    const c1 = await request('POST', '/api/transactions', {
        category_id: 8,
        amount: 0.1,
        description: 'Paise test 1',
        date: '2026-08-01',
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.json.data.amount_paise, 10);

    const c2 = await request('POST', '/api/transactions', {
        category_id: 8,
        amount: 0.2,
        description: 'Paise test 2',
        date: '2026-08-02',
    });
    assert.equal(c2.status, 201);
    assert.equal(c2.json.data.amount_paise, 20);

    const summary = await request('GET', '/api/summary?month=2026-08');
    assert.equal(summary.status, 200);
    assert.equal(summary.json.data.total_expense, 0.3);

    const updated = await request('PUT', `/api/transactions/${c1.json.data.id}`, {
        category_id: 8,
        amount: 15.75,
        description: 'Updated paise test',
        date: '2026-08-01',
    });
    assert.equal(updated.status, 200);

    const del1 = await request('DELETE', `/api/transactions/${c1.json.data.id}`);
    const del2 = await request('DELETE', `/api/transactions/${c2.json.data.id}`);
    assert.equal(del1.status, 200);
    assert.equal(del2.status, 200);

    const delMissing = await request('DELETE', `/api/transactions/${c1.json.data.id}`);
    assert.equal(delMissing.status, 404);
});

test('Invalid transaction inputs and missing summary month return 400', async () => {
    const badAmount = await request('POST', '/api/transactions', {
        category_id: 8,
        amount: -50,
        date: '2026-08-01',
    });
    assert.equal(badAmount.status, 400);

    const badDate = await request('POST', '/api/transactions', {
        category_id: 8,
        amount: 50,
        date: '2026/08/01',
    });
    assert.equal(badDate.status, 400);

    const missingMonth = await request('GET', '/api/summary');
    assert.equal(missingMonth.status, 400);
});

test('Budget upsert, budget-health calculation, and delete work cleanly', async () => {
    const upsert = await request('POST', '/api/budgets', {
        category_id: 7,
        amount: 2000,
        month: '2026-09',
    });
    assert.equal(upsert.status, 200);
    assert.equal(upsert.json.data.amount_paise, 200000);

    const tx = await request('POST', '/api/transactions', {
        category_id: 7,
        amount: 2100,
        description: 'Mess bill',
        date: '2026-09-05',
    });
    assert.equal(tx.status, 201);

    const health = await request('GET', '/api/budget-health?month=2026-09');
    assert.equal(health.status, 200);
    assert.equal(health.json.data.length, 1);
    assert.equal(health.json.data[0].status, 'exceeded');
    assert.equal(health.json.data[0].remaining_amount, -100);

    const budgets = await request('GET', '/api/budgets?month=2026-09');
    const budgetId = budgets.json.data[0].id;
    const delBudget = await request('DELETE', `/api/budgets/${budgetId}`);
    assert.equal(delBudget.status, 200);
    await request('DELETE', `/api/transactions/${tx.json.data.id}`);
});

test('Optional AI routes return 503 when API keys are omitted', async () => {
    const chat = await request('POST', '/api/chat', { message: 'How did I spend?' });
    assert.equal(chat.status, 503);

    const roast = await request('GET', '/api/roast?month=2026-01');
    assert.equal(roast.status, 503);
});

test('Legacy REAL database migrates to integer paise with backup and supports rollback', async () => {
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-mig-'));
    const legacyPath = path.join(migDir, 'legacy.db');

    // Create a legacy SQLite database without amount_paise columns
    const SQL = await initSqlJs();
    const legacyDb = new SQL.Database();
    legacyDb.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, type TEXT NOT NULL, icon TEXT, color TEXT);
        CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, category_id INTEGER NOT NULL, amount REAL NOT NULL, description TEXT, date DATE NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE budgets (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, category_id INTEGER NOT NULL, amount REAL NOT NULL, month TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE recurring_transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, category_id INTEGER NOT NULL, amount REAL NOT NULL, description TEXT, frequency TEXT, next_due_date DATE NOT NULL);
        CREATE TABLE user_settings (user_id INTEGER PRIMARY KEY, theme TEXT DEFAULT 'dark', currency TEXT DEFAULT 'INR', monthly_goal REAL DEFAULT 1000, alert_threshold INTEGER DEFAULT 80, ai_advisor_enabled INTEGER DEFAULT 1, receipt_scan_enabled INTEGER DEFAULT 1, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
        INSERT INTO users (id, name, email) VALUES (1, 'Legacy', 'legacy@example.com');
        INSERT INTO categories (id, name, type) VALUES (1, 'Food', 'expense');
        INSERT INTO transactions (user_id, category_id, amount, description, date) VALUES (1, 1, 123.45, 'Lunch', '2026-01-10');
    `);
    fs.writeFileSync(legacyPath, Buffer.from(legacyDb.export()));
    legacyDb.close();

    try {
        await database.initializeDatabase(legacyPath);
        const backups = fs.readdirSync(migDir).filter((f) => f.includes('.bak.'));
        assert.equal(backups.length, 1);

        const migratedRow = database.queryOne('SELECT amount, amount_paise FROM transactions WHERE id = 1');
        assert.equal(migratedRow.amount_paise, 12345);

        const backupFile = path.join(migDir, backups[0]);
        database.rollbackPaiseMigration(backupFile);
        database.closeDatabase();

        const restoredBuf = fs.readFileSync(legacyPath);
        const restoredDb = new SQL.Database(restoredBuf);
        const cols = restoredDb.exec('PRAGMA table_info(transactions)')[0].values.map((r) => r[1]);
        assert.equal(cols.includes('amount_paise'), false);
        restoredDb.close();
    } finally {
        // Re-open test DB so after hook stays valid
        await database.initializeDatabase(path.join(tmpDir, 'test.db'));
        fs.rmSync(migDir, { recursive: true, force: true });
    }
});
