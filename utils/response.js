const database = require('../database');
const valkey = require('../valkey');

function apiResponse(res, success, data = null, error = null, status = 400) {
    if (success) {
        return res.json({ success: true, data });
    }
    return res.status(status).json({ success: false, error });
}

async function safeSetCache(cacheKey, value, ttlSeconds) {
    await valkey.setCache(cacheKey, value, ttlSeconds).catch((error) => {
        console.warn('[Cache set skipped]', cacheKey, error.message);
    });
}

async function safeFlushTag(tag) {
    await valkey.flushTag(tag).catch((error) => {
        console.warn('[Cache invalidation skipped]', tag, error.message);
    });
}

function getCurrentMonth() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function createActivityNotification(type, title, message) {
    try {
        return database.createNotification({ user_id: 1, type, title, message });
    } catch (error) {
        console.error('Notification create error:', error);
        return null;
    }
}

function parsePositiveInt(raw) {
    if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
    if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) {
        const n = Number(raw.trim());
        return Number.isSafeInteger(n) ? n : null;
    }
    return null;
}

module.exports = {
    apiResponse,
    safeSetCache,
    safeFlushTag,
    getCurrentMonth,
    createActivityNotification,
    parsePositiveInt,
};
