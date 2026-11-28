const express = require('express');
const database = require('../database');
const valkey = require('../valkey');
const { apiResponse, getCurrentMonth, createActivityNotification } = require('../utils/response');

const router = express.Router();

router.get('/health', async (req, res) => {
    let dbConnected = false;
    try {
        dbConnected = Boolean(database.getDb());
    } catch {
        dbConnected = false;
    }
    const valkeyStatus = valkey.isValkeyConnected() ? 'connected' : 'disconnected';

    res.status(dbConnected ? 200 : 503).json({
        status: dbConnected ? 'healthy' : 'unhealthy',
        demoMode: true,
        demoUser: 'Irfan (synthetic student dataset)',
        database: dbConnected ? 'connected' : 'disconnected',
        cache: valkeyStatus,
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
    });
});

router.get('/api/user', async (req, res) => {
    try {
        const user = database.getUserById(1);
        if (user) {
            apiResponse(res, true, { ...user, demoAccount: true });
        } else {
            apiResponse(res, false, null, 'User not found', 404);
        }
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.put('/api/user', async (req, res) => {
    try {
        const { name, email } = req.body;
        if (!name || !email || typeof name !== 'string' || typeof email !== 'string') {
            return apiResponse(res, false, null, 'name and email are required');
        }

        const user = database.updateUser(1, { name: name.trim(), email: email.trim() });
        createActivityNotification('profile', 'Profile updated', `${user.name}'s profile details were saved.`);
        apiResponse(res, true, { ...user, demoAccount: true });
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.get('/api/settings', async (req, res) => {
    try {
        apiResponse(res, true, database.getSettings(1));
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.put('/api/settings', async (req, res) => {
    try {
        const { theme, currency, monthly_goal, alert_threshold, ai_advisor_enabled, receipt_scan_enabled } = req.body;
        if (theme && !['light', 'dark', 'system'].includes(theme)) {
            return apiResponse(res, false, null, 'theme must be light, dark, or system');
        }

        const settings = database.updateSettings(1, {
            theme,
            currency,
            monthly_goal,
            alert_threshold,
            ai_advisor_enabled,
            receipt_scan_enabled,
        });

        createActivityNotification('settings', 'Settings saved', 'System settings were updated successfully.');
        apiResponse(res, true, settings);
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.get('/api/notifications', async (req, res) => {
    try {
        const month = req.query.month || getCurrentMonth();
        const stored = database.getStoredNotifications(1, 30).map((item) => ({
            id: `stored-${item.id}`,
            source_id: item.id,
            type: item.type,
            title: item.title,
            message: item.message,
            is_read: Boolean(item.is_read),
            created_at: item.created_at,
        }));

        const budgetAlerts = database
            .getBudgetHealth(month)
            .filter((item) => ['critical', 'exceeded'].includes(item.status))
            .map((item) => ({
                id: `budget-${item.budget_id}`,
                type: item.status === 'exceeded' ? 'danger' : 'warning',
                title: item.status === 'exceeded' ? `${item.category_name} is over budget` : `${item.category_name} is near the limit`,
                message: `${item.category_name}: Rs. ${Math.round(item.spent_amount)} spent of Rs. ${Math.round(item.budget_amount)} for ${month}.`,
                is_read: false,
                created_at: new Date().toISOString(),
            }));

        const recent = database.getRecentTransactions(5).map((item) => ({
            id: `transaction-${item.id}`,
            type: item.category_type === 'income' ? 'income' : 'expense',
            title: item.category_type === 'income' ? 'Income recorded' : 'Expense recorded',
            message: `${item.category_name}: Rs. ${Math.round(item.amount)}${item.description ? ` for ${item.description}` : ''}.`,
            is_read: true,
            created_at: item.created_at || item.date,
        }));

        apiResponse(res, true, [...budgetAlerts, ...stored, ...recent]);
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.post('/api/notifications/read', async (req, res) => {
    try {
        database.markNotificationsRead(1);
        apiResponse(res, true, { read: true });
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.get('/api/support', async (req, res) => {
    try {
        apiResponse(res, true, database.getSupportRequests(1));
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.post('/api/support', async (req, res) => {
    try {
        const { subject, category, message } = req.body;
        if (!subject || !message) {
            return apiResponse(res, false, null, 'subject and message are required');
        }

        const request = database.createSupportRequest({
            user_id: 1,
            subject: subject.trim(),
            category: category || 'General',
            message: message.trim(),
        });
        createActivityNotification('support', 'Support request submitted', `Ticket #${request.id} was created for ${request.category}.`);
        apiResponse(res, true, request);
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.get('/api/cache/status', async (req, res) => {
    try {
        const connected = valkey.isValkeyConnected();
        let keyCount = 0;
        let memoryUsed = 'unknown';

        if (connected) {
            keyCount = await valkey.getKeyCount();
            memoryUsed = await valkey.getMemoryInfo();
        }

        res.json({ connected, keyCount, memoryUsed });
    } catch (error) {
        console.error('Cache status error:', error);
        res.json({ connected: false, keyCount: 0, memoryUsed: 'error' });
    }
});

router.post('/api/cache/flush', async (req, res) => {
    try {
        const isDev = process.env.NODE_ENV !== 'production';
        const secret = req.headers['x-cache-flush-secret'];

        if (!isDev && secret !== process.env.CACHE_FLUSH_SECRET) {
            return res.status(403).json({ success: false, error: 'Forbidden' });
        }

        const deletedCount = await valkey.deleteCachePattern('sf:*');
        res.json({ success: true, deletedCount });
    } catch (error) {
        console.error('Cache flush error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

module.exports = router;
