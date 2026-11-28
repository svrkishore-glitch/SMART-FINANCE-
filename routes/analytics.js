const express = require('express');
const database = require('../database');
const valkey = require('../valkey');
const { apiResponse, safeSetCache, parsePositiveInt } = require('../utils/response');

const router = express.Router();

router.get('/api/summary', async (req, res) => {
    try {
        const { month } = req.query;
        if (!month) {
            return apiResponse(res, false, null, 'month parameter is required (YYYY-MM)');
        }

        const cacheKey = `sf:summary:${month}`;
        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const summary = database.getMonthlySummary(month);
        const result = summary || { month, total_income: 0, total_expense: 0, savings: 0 };

        await safeSetCache(cacheKey, result, 300);
        apiResponse(res, true, result);
    } catch (error) {
        apiResponse(res, false, null, error.message, 500);
    }
});

router.get('/api/trend', async (req, res) => {
    try {
        const months = parsePositiveInt(req.query.months) || 6;
        const cacheKey = `sf:trend:${months}`;

        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, [...cached].reverse());
        }

        const trend = database.getTrendData(months);
        const result = trend.reverse();

        await safeSetCache(cacheKey, result, 600);
        apiResponse(res, true, result);
    } catch {
        const months = parsePositiveInt(req.query.months) || 6;
        apiResponse(res, true, database.getTrendData(months).reverse());
    }
});

router.get('/api/category-breakdown', async (req, res) => {
    try {
        const { month } = req.query;
        if (!month) {
            return apiResponse(res, false, null, 'month parameter is required (YYYY-MM)');
        }

        const cacheKey = `sf:breakdown:${month}`;
        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const breakdown = database.getCategoryBreakdown(month);
        await safeSetCache(cacheKey, breakdown, 300);
        apiResponse(res, true, breakdown);
    } catch (error) {
        apiResponse(res, false, null, error.message, 500);
    }
});

router.get('/api/expense-by-category', async (req, res) => {
    try {
        const { month } = req.query;
        if (!month) {
            return apiResponse(res, false, null, 'month parameter is required (YYYY-MM)');
        }

        const cacheKey = `sf:expense-cat:${month}`;
        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const expenses = database.getExpenseByCategory(month);
        await safeSetCache(cacheKey, expenses, 300);
        apiResponse(res, true, expenses);
    } catch (error) {
        apiResponse(res, false, null, error.message, 500);
    }
});

router.get('/api/category-history', async (req, res) => {
    try {
        const months = parsePositiveInt(req.query.months) || 6;
        const cacheKey = `sf:cat-hist:${months}`;
        const cached = await valkey.getCache(cacheKey);
        if (cached) return apiResponse(res, true, cached);

        const history = database.getCategoryHistory(months);
        await safeSetCache(cacheKey, history, 600);
        apiResponse(res, true, history);
    } catch {
        const months = parsePositiveInt(req.query.months) || 6;
        apiResponse(res, true, database.getCategoryHistory(months));
    }
});

module.exports = router;
