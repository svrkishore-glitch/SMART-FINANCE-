const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const database = require('./database');
const valkey = require('./valkey');

const systemRoutes = require('./routes/system');
const transactionRoutes = require('./routes/transactions');
const budgetRoutes = require('./routes/budgets');
const analyticsRoutes = require('./routes/analytics');
const aiRoutes = require('./routes/ai');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(systemRoutes);
app.use(transactionRoutes);
app.use(budgetRoutes);
app.use(analyticsRoutes);
app.use(aiRoutes);

app.get(/^(?!\/api).*/, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ success: false, error: 'Invalid JSON payload' });
    }
    console.error('Unhandled error:', err);
    if (req.path.startsWith('/api')) {
        return res.status(err.status || 500).json({
            success: false,
            error: err.message || 'Internal server error',
        });
    }
    next(err);
});

async function startServer(options = {}) {
    await database.initializeDatabase(options.dbPath);
    if (process.env.NODE_ENV !== 'test' && process.env.SKIP_VALKEY !== 'true') {
        valkey.deleteCachePattern('sf:*').catch(() => {});
    }
    const listenPort = options.port !== undefined ? options.port : PORT;
    return new Promise((resolve) => {
        const server = app.listen(listenPort, () => {
            console.log(`SmartFinance running at http://localhost:${server.address().port}`);
            resolve(server);
        });
    });
}

if (require.main === module) {
    startServer().catch((err) => {
        console.error('[Database] Initialization failed:', err);
        process.exit(1);
    });
}

module.exports = { app, startServer };
