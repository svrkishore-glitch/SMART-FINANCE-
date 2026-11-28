const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

let db = null;
let activeDbPath = null;

function resolveDbPath(overridePath) {
    if (overridePath) return path.resolve(overridePath);
    if (process.env.DB_PATH) return path.resolve(process.env.DB_PATH);
    const isProd = process.env.NODE_ENV === 'production';
    const dbFolder = isProd ? '/data' : __dirname;
    if (isProd && !fs.existsSync(dbFolder)) {
        try {
            fs.mkdirSync(dbFolder, { recursive: true });
        } catch (err) {
            console.warn(`[Database] Could not create ${dbFolder}, falling back to local`, err.message);
        }
    }
    return path.join(dbFolder, 'smartfinance.db');
}

function toPaise(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num)) {
        throw new Error('Amount must be a finite number.');
    }
    return Math.round(num * 100);
}

function fromPaise(paise) {
    return Number((Number(paise || 0) / 100).toFixed(2));
}

function hasColumn(tableName, columnName) {
    const cols = queryAll(`PRAGMA table_info(${tableName})`);
    return cols.some((col) => col.name === columnName);
}

function backupDatabaseFile(targetPath) {
    if (!targetPath || !fs.existsSync(targetPath)) return null;
    const backupPath = `${targetPath}.bak.${Date.now()}`;
    fs.copyFileSync(targetPath, backupPath);
    return backupPath;
}

/**
 * Idempotent migration adding integer paise columns and backfilling existing rows.
 * Creates a filesystem backup before modifying an existing database file.
 */
function migrateToPaiseStorage(options = {}) {
    const applied = queryOne(
        "SELECT version FROM schema_migrations WHERE version = '001_integer_paise'"
    );
    if (applied) {
        return { migrated: false, backupPath: null };
    }

    let backupPath = null;
    if (options.backup !== false && activeDbPath && fs.existsSync(activeDbPath)) {
        backupPath = backupDatabaseFile(activeDbPath);
    }

    const targets = [
        ['transactions', 'amount_paise', 'amount'],
        ['budgets', 'amount_paise', 'amount'],
        ['recurring_transactions', 'amount_paise', 'amount'],
        ['user_settings', 'monthly_goal_paise', 'monthly_goal'],
    ];

    for (const [table, paiseCol, sourceCol] of targets) {
        if (!hasColumn(table, paiseCol)) {
            getDb().run(`ALTER TABLE ${table} ADD COLUMN ${paiseCol} INTEGER`);
        }
        getDb().run(
            `UPDATE ${table} SET ${paiseCol} = CAST(ROUND(COALESCE(${sourceCol}, 0) * 100) AS INTEGER) WHERE ${paiseCol} IS NULL`
        );
    }

    getDb().run("INSERT OR IGNORE INTO schema_migrations (version) VALUES ('001_integer_paise')");
    saveDatabase();
    return { migrated: true, backupPath };
}

function rollbackPaiseMigration(backupPath) {
    if (backupPath && fs.existsSync(backupPath) && activeDbPath) {
        if (db) {
            db.close();
            db = null;
        }
        fs.copyFileSync(backupPath, activeDbPath);
        return true;
    }
    getDb().run("DELETE FROM schema_migrations WHERE version = '001_integer_paise'");
    for (const [table, paiseCol] of [
        ['transactions', 'amount_paise'],
        ['budgets', 'amount_paise'],
        ['recurring_transactions', 'amount_paise'],
        ['user_settings', 'monthly_goal_paise'],
    ]) {
        if (hasColumn(table, paiseCol)) {
            getDb().run(`UPDATE ${table} SET ${paiseCol} = NULL`);
        }
    }
    saveDatabase();
    return true;
}

async function initializeDatabase(overridePath) {
    activeDbPath = resolveDbPath(overridePath);
    const SQL = await initSqlJs();
    const dbExists = fs.existsSync(activeDbPath);

    if (dbExists) {
        const fileBuffer = fs.readFileSync(activeDbPath);
        db = new SQL.Database(fileBuffer);
        console.log(`[Database] Loaded existing DB from ${activeDbPath}`);
    } else {
        db = new SQL.Database();
        console.log(`[Database] Created new DB at ${activeDbPath}`);
    }

    const schemaPath = path.join(__dirname, 'schema.sql');
    if (fs.existsSync(schemaPath)) {
        const schema = fs.readFileSync(schemaPath, 'utf8');
        db.exec(schema);
    }

    if (!dbExists) {
        const seedPath = path.join(__dirname, 'seed.sql');
        if (fs.existsSync(seedPath)) {
            const seed = fs.readFileSync(seedPath, 'utf8');
            db.exec(seed);
            console.log('[Database] Initial seed data applied');
        }
    }

    migrateToPaiseStorage({ backup: dbExists });
    saveDatabase();
    return db;
}

function saveDatabase() {
    if (!db || !activeDbPath) return;
    fs.mkdirSync(path.dirname(activeDbPath), { recursive: true });
    const data = db.export();
    fs.writeFileSync(activeDbPath, Buffer.from(data));
}

function getDb() {
    if (!db) {
        throw new Error('Database not initialized. Call initializeDatabase() first.');
    }
    return db;
}

function closeDatabase() {
    if (db) {
        saveDatabase();
        db.close();
        db = null;
    }
}

function queryAll(sql, params = []) {
    const stmt = getDb().prepare(sql);
    stmt.bind(params);
    const results = [];
    while (stmt.step()) {
        results.push(stmt.getAsObject());
    }
    stmt.free();
    return results;
}

function queryOne(sql, params = []) {
    const results = queryAll(sql, params);
    return results[0] || null;
}

function runQuery(sql, params = []) {
    getDb().run(sql, params);
    const changes = getDb().getRowsModified();
    saveDatabase();
    return { changes };
}

function getUserById(userId) {
    return queryOne('SELECT id, name, email, created_at FROM users WHERE id = ?', [userId]);
}

function updateUser(userId, user) {
    const { name, email } = user;
    runQuery('UPDATE users SET name = ?, email = ? WHERE id = ?', [name, email, userId]);
    return getUserById(userId);
}

function getAllUsers() {
    return queryAll('SELECT id, name, email, created_at FROM users');
}

function getAllCategories() {
    return queryAll('SELECT * FROM categories ORDER BY type, name');
}

function getCategoriesByType(type) {
    return queryAll('SELECT * FROM categories WHERE type = ? ORDER BY name', [type]);
}

function getCategoryById(categoryId) {
    return queryOne('SELECT * FROM categories WHERE id = ?', [categoryId]);
}

function normalizeMoneyRow(row) {
    if (!row) return row;
    if (row.amount_paise != null) {
        row.amount = fromPaise(row.amount_paise);
    }
    return row;
}

function getTransactions(params) {
    const { month, category_id, page = 1, limit = 10 } = params;
    const offset = (page - 1) * limit;

    let query = `
        SELECT t.*, c.name as category_name, c.icon as category_icon, c.color as category_color, c.type as category_type
        FROM transactions t
        JOIN categories c ON t.category_id = c.id
        WHERE t.user_id = 1
    `;
    const queryParams = [];

    if (month) {
        query += ' AND strftime("%Y-%m", t.date) = ?';
        queryParams.push(month);
    }
    if (category_id) {
        query += ' AND t.category_id = ?';
        queryParams.push(category_id);
    }

    query += ' ORDER BY t.date DESC, t.id DESC LIMIT ? OFFSET ?';
    queryParams.push(limit, offset);

    const transactions = queryAll(query, queryParams).map(normalizeMoneyRow);

    let countQuery = 'SELECT COUNT(*) as total FROM transactions WHERE user_id = 1';
    const countParams = [];
    if (month) {
        countQuery += ' AND strftime("%Y-%m", date) = ?';
        countParams.push(month);
    }
    if (category_id) {
        countQuery += ' AND category_id = ?';
        countParams.push(category_id);
    }

    const total = queryOne(countQuery, countParams)?.total || 0;
    return { transactions, total, page, limit };
}

function createTransaction(transaction) {
    const { user_id, category_id, amount, description, date } = transaction;
    const amountPaise = toPaise(amount);
    const normalizedAmount = fromPaise(amountPaise);
    runQuery(
        `INSERT INTO transactions (user_id, category_id, amount, amount_paise, description, date)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [user_id, category_id, normalizedAmount, amountPaise, description, date]
    );

    return normalizeMoneyRow(
        queryOne(
            `SELECT t.*, c.name as category_name, c.icon as category_icon, c.color as category_color, c.type as category_type
             FROM transactions t
             JOIN categories c ON t.category_id = c.id
             WHERE t.user_id = ?
             ORDER BY t.id DESC
             LIMIT 1`,
            [user_id]
        )
    );
}

function updateTransaction(id, transaction) {
    const { category_id, amount, description, date } = transaction;
    const amountPaise = toPaise(amount);
    const normalizedAmount = fromPaise(amountPaise);
    const { changes } = runQuery(
        `UPDATE transactions
         SET category_id = ?, amount = ?, amount_paise = ?, description = ?, date = ?
         WHERE id = ? AND user_id = 1`,
        [category_id, normalizedAmount, amountPaise, description, date, id]
    );
    return changes > 0;
}

function deleteTransaction(id) {
    const { changes } = runQuery('DELETE FROM transactions WHERE id = ? AND user_id = 1', [id]);
    return changes > 0;
}

function getRecentTransactions(limit = 5) {
    return queryAll(
        `SELECT t.*, c.name as category_name, c.icon as category_icon, c.color as category_color, c.type as category_type
         FROM transactions t
         JOIN categories c ON t.category_id = c.id
         WHERE t.user_id = 1
         ORDER BY t.date DESC, t.id DESC
         LIMIT ?`,
        [limit]
    ).map(normalizeMoneyRow);
}

function getMonthlySummary(month) {
    const row = queryOne(
        `SELECT
            strftime('%Y-%m', t.date) as month,
            SUM(CASE WHEN c.type = 'income' THEN COALESCE(t.amount_paise, CAST(ROUND(t.amount * 100) AS INTEGER)) ELSE 0 END) as income_paise,
            SUM(CASE WHEN c.type = 'expense' THEN COALESCE(t.amount_paise, CAST(ROUND(t.amount * 100) AS INTEGER)) ELSE 0 END) as expense_paise
         FROM transactions t
         JOIN categories c ON t.category_id = c.id
         WHERE t.user_id = 1 AND strftime('%Y-%m', t.date) = ?
         GROUP BY strftime('%Y-%m', t.date)`,
        [month]
    );
    if (!row) return null;
    const incomePaise = Number(row.income_paise || 0);
    const expensePaise = Number(row.expense_paise || 0);
    return {
        month: row.month,
        total_income: fromPaise(incomePaise),
        total_expense: fromPaise(expensePaise),
        savings: fromPaise(incomePaise - expensePaise),
    };
}

function getBudgetHealth(month) {
    const baseSql = `
        SELECT
            b.id as budget_id,
            b.category_id,
            c.name as category_name,
            c.icon as category_icon,
            c.color as category_color,
            COALESCE(b.amount_paise, CAST(ROUND(b.amount * 100) AS INTEGER)) as budget_paise,
            b.month,
            COALESCE(SUM(COALESCE(t.amount_paise, CAST(ROUND(t.amount * 100) AS INTEGER))), 0) as spent_paise
        FROM budgets b
        JOIN categories c ON b.category_id = c.id
        LEFT JOIN transactions t ON b.category_id = t.category_id
            AND strftime('%Y-%m', t.date) = b.month
            AND t.user_id = b.user_id
        WHERE b.user_id = 1
        ${month ? 'AND b.month = ?' : ''}
        GROUP BY b.id, b.category_id, c.name, c.icon, c.color, b.amount_paise, b.amount, b.month
    `;
    const rows = month ? queryAll(baseSql, [month]) : queryAll(baseSql);
    return rows.map((row) => {
        const budgetPaise = Number(row.budget_paise || 0);
        const spentPaise = Number(row.spent_paise || 0);
        const remainingPaise = budgetPaise - spentPaise;
        let status = 'healthy';
        if (spentPaise >= budgetPaise) status = 'exceeded';
        else if (budgetPaise > 0 && remainingPaise / budgetPaise <= 0.2) status = 'critical';
        else if (budgetPaise > 0 && remainingPaise / budgetPaise <= 0.5) status = 'warning';

        return {
            budget_id: row.budget_id,
            category_id: row.category_id,
            category_name: row.category_name,
            category_icon: row.category_icon,
            category_color: row.category_color,
            budget_amount: fromPaise(budgetPaise),
            month: row.month,
            spent_amount: fromPaise(spentPaise),
            remaining_amount: fromPaise(remainingPaise),
            status,
        };
    });
}

function getBudgets(month) {
    const sql = month
        ? `SELECT b.*, c.name as category_name, c.icon as category_icon, c.color as category_color
           FROM budgets b
           JOIN categories c ON b.category_id = c.id
           WHERE b.user_id = 1 AND b.month = ?
           ORDER BY c.name`
        : `SELECT b.*, c.name as category_name, c.icon as category_icon, c.color as category_color
           FROM budgets b
           JOIN categories c ON b.category_id = c.id
           WHERE b.user_id = 1
           ORDER BY b.month DESC, c.name`;
    return (month ? queryAll(sql, [month]) : queryAll(sql)).map(normalizeMoneyRow);
}

function upsertBudget(budget) {
    const { user_id, category_id, amount, month } = budget;
    const amountPaise = toPaise(amount);
    const normalizedAmount = fromPaise(amountPaise);
    runQuery(
        `INSERT OR REPLACE INTO budgets (user_id, category_id, amount, amount_paise, month)
         VALUES (?, ?, ?, ?, ?)`,
        [user_id, category_id, normalizedAmount, amountPaise, month]
    );
    return { user_id, category_id, amount: normalizedAmount, amount_paise: amountPaise, month };
}

function deleteBudget(id) {
    const { changes } = runQuery('DELETE FROM budgets WHERE id = ? AND user_id = 1', [id]);
    return changes > 0;
}

function getTrendData(months = 6) {
    const rows = queryAll(
        `SELECT
            strftime('%Y-%m', t.date) as month,
            SUM(CASE WHEN c.type = 'income' THEN COALESCE(t.amount_paise, CAST(ROUND(t.amount * 100) AS INTEGER)) ELSE 0 END) as income_paise,
            SUM(CASE WHEN c.type = 'expense' THEN COALESCE(t.amount_paise, CAST(ROUND(t.amount * 100) AS INTEGER)) ELSE 0 END) as expense_paise
         FROM transactions t
         JOIN categories c ON t.category_id = c.id
         WHERE t.user_id = 1
         GROUP BY strftime('%Y-%m', t.date)
         ORDER BY month DESC
         LIMIT ?`,
        [months]
    );
    return rows.map((row) => {
        const incomePaise = Number(row.income_paise || 0);
        const expensePaise = Number(row.expense_paise || 0);
        return {
            month: row.month,
            total_income: fromPaise(incomePaise),
            total_expense: fromPaise(expensePaise),
            savings: fromPaise(incomePaise - expensePaise),
        };
    });
}

function getCategoryBreakdown(month) {
    const rows = queryAll(
        `SELECT
            c.id as category_id,
            c.name as category_name,
            c.icon as category_icon,
            c.color as category_color,
            c.type as category_type,
            SUM(COALESCE(t.amount_paise, CAST(ROUND(t.amount * 100) AS INTEGER))) as total_paise,
            COUNT(*) as transaction_count
         FROM transactions t
         JOIN categories c ON t.category_id = c.id
         WHERE t.user_id = 1
           AND c.type = 'expense'
           AND strftime('%Y-%m', t.date) = ?
         GROUP BY c.id, c.name, c.icon, c.color, c.type
         ORDER BY total_paise DESC
         LIMIT 5`,
        [month]
    );
    return rows.map((row) => ({
        category_id: row.category_id,
        category_name: row.category_name,
        category_icon: row.category_icon,
        category_color: row.category_color,
        category_type: row.category_type,
        total_amount: fromPaise(row.total_paise),
        transaction_count: row.transaction_count,
    }));
}

function getExpenseByCategory(month) {
    const rows = queryAll(
        `SELECT c.id, c.name, c.icon, c.color,
                SUM(COALESCE(t.amount_paise, CAST(ROUND(t.amount * 100) AS INTEGER))) as total_paise,
                COUNT(*) as count
         FROM transactions t
         JOIN categories c ON t.category_id = c.id
         WHERE t.user_id = 1
           AND c.type = 'expense'
           AND strftime('%Y-%m', t.date) = ?
         GROUP BY c.id, c.name, c.icon, c.color
         ORDER BY total_paise DESC`,
        [month]
    );
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        icon: row.icon,
        color: row.color,
        total: fromPaise(row.total_paise),
        count: row.count,
    }));
}

function getCategoryHistory(months = 6) {
    const numMonths = Number(months) || 6;
    const result = queryAll(
        `SELECT c.id as category_id, c.name as category_name, c.icon as category_icon,
                c.color as category_color, strftime('%Y-%m', t.date) as month,
                SUM(COALESCE(t.amount_paise, CAST(ROUND(t.amount * 100) AS INTEGER))) as total_paise
         FROM transactions t
         JOIN categories c ON t.category_id = c.id
         WHERE t.user_id = 1 AND c.type = 'expense'
         GROUP BY c.id, c.name, c.icon, c.color, month
         ORDER BY month ASC, total_paise DESC`
    ).map((row) => ({
        category_id: row.category_id,
        category_name: row.category_name,
        category_icon: row.category_icon,
        category_color: row.category_color,
        month: row.month,
        total_amount: fromPaise(row.total_paise),
    }));
    const uniqueMonths = [...new Set(result.map((r) => r.month))].sort().slice(-numMonths);
    return result.filter((r) => uniqueMonths.includes(r.month));
}

function getCurrentMonthDay() {
    return new Date().getDate();
}

function getRecurringTransactions() {
    return queryAll(
        `SELECT r.*, c.name as category_name, c.icon as category_icon, c.color as category_color
         FROM recurring_transactions r
         JOIN categories c ON r.category_id = c.id
         WHERE r.user_id = 1
         ORDER BY r.next_due_date`
    ).map(normalizeMoneyRow);
}

function createRecurringTransaction(transaction) {
    const { user_id, category_id, amount, description, frequency, next_due_date } = transaction;
    const amountPaise = toPaise(amount);
    const normalizedAmount = fromPaise(amountPaise);
    runQuery(
        `INSERT INTO recurring_transactions (user_id, category_id, amount, amount_paise, description, frequency, next_due_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [user_id, category_id, normalizedAmount, amountPaise, description, frequency, next_due_date]
    );

    return normalizeMoneyRow(
        queryOne(
            `SELECT r.*, c.name as category_name, c.icon as category_icon, c.color as category_color
             FROM recurring_transactions r
             JOIN categories c ON r.category_id = c.id
             WHERE r.user_id = ?
             ORDER BY r.id DESC
             LIMIT 1`,
            [user_id]
        )
    );
}

function deleteRecurringTransaction(id) {
    const { changes } = runQuery('DELETE FROM recurring_transactions WHERE id = ? AND user_id = 1', [id]);
    return changes > 0;
}

function getSettings(userId = 1) {
    let settings = queryOne('SELECT * FROM user_settings WHERE user_id = ?', [userId]);
    if (!settings) {
        runQuery(
            `INSERT INTO user_settings (user_id, theme, currency, monthly_goal, monthly_goal_paise, alert_threshold, ai_advisor_enabled, receipt_scan_enabled)
             VALUES (?, 'dark', 'INR', 1000, 100000, 80, 1, 1)`,
            [userId]
        );
        settings = queryOne('SELECT * FROM user_settings WHERE user_id = ?', [userId]);
    }
    if (settings && settings.monthly_goal_paise != null) {
        settings.monthly_goal = fromPaise(settings.monthly_goal_paise);
    }
    return settings;
}

function updateSettings(userId = 1, settings = {}) {
    const current = getSettings(userId);
    const goalPaise = toPaise(settings.monthly_goal ?? current.monthly_goal ?? 1000);
    const next = {
        theme: settings.theme || current.theme || 'dark',
        currency: settings.currency || current.currency || 'INR',
        monthly_goal: fromPaise(goalPaise),
        monthly_goal_paise: goalPaise,
        alert_threshold: Number(settings.alert_threshold ?? current.alert_threshold ?? 80),
        ai_advisor_enabled:
            settings.ai_advisor_enabled === undefined
                ? current.ai_advisor_enabled
                : Number(Boolean(settings.ai_advisor_enabled)),
        receipt_scan_enabled:
            settings.receipt_scan_enabled === undefined
                ? current.receipt_scan_enabled
                : Number(Boolean(settings.receipt_scan_enabled)),
    };

    runQuery(
        `INSERT OR REPLACE INTO user_settings
            (user_id, theme, currency, monthly_goal, monthly_goal_paise, alert_threshold, ai_advisor_enabled, receipt_scan_enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [
            userId,
            next.theme,
            next.currency,
            next.monthly_goal,
            next.monthly_goal_paise,
            next.alert_threshold,
            next.ai_advisor_enabled,
            next.receipt_scan_enabled,
        ]
    );

    return getSettings(userId);
}

function createNotification(notification) {
    const { user_id = 1, type, title, message } = notification;
    runQuery(
        'INSERT INTO notifications (user_id, type, title, message) VALUES (?, ?, ?, ?)',
        [user_id, type, title, message]
    );
    return queryOne('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1', [user_id]);
}

function getStoredNotifications(userId = 1, limit = 20) {
    return queryAll(
        'SELECT * FROM notifications WHERE user_id = ? ORDER BY datetime(created_at) DESC, id DESC LIMIT ?',
        [userId, limit]
    );
}

function markNotificationsRead(userId = 1) {
    runQuery('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [userId]);
    return true;
}

function createSupportRequest(request) {
    const { user_id = 1, subject, category = 'General', message } = request;
    runQuery(
        'INSERT INTO support_requests (user_id, subject, category, message) VALUES (?, ?, ?, ?)',
        [user_id, subject, category, message]
    );
    return queryOne('SELECT * FROM support_requests WHERE user_id = ? ORDER BY id DESC LIMIT 1', [user_id]);
}

function getSupportRequests(userId = 1) {
    return queryAll(
        'SELECT * FROM support_requests WHERE user_id = ? ORDER BY datetime(created_at) DESC, id DESC',
        [userId]
    );
}

module.exports = {
    initializeDatabase,
    closeDatabase,
    migrateToPaiseStorage,
    rollbackPaiseMigration,
    toPaise,
    fromPaise,
    getDb,
    queryAll,
    queryOne,
    getUserById,
    updateUser,
    getAllUsers,
    getAllCategories,
    getCategoriesByType,
    getCategoryById,
    getTransactions,
    createTransaction,
    updateTransaction,
    deleteTransaction,
    getRecentTransactions,
    getMonthlySummary,
    getBudgetHealth,
    getBudgets,
    upsertBudget,
    deleteBudget,
    getTrendData,
    getCategoryBreakdown,
    getExpenseByCategory,
    getCategoryHistory,
    getCurrentMonthDay,
    getRecurringTransactions,
    createRecurringTransaction,
    deleteRecurringTransaction,
    getSettings,
    updateSettings,
    createNotification,
    getStoredNotifications,
    markNotificationsRead,
    createSupportRequest,
    getSupportRequests,
};
