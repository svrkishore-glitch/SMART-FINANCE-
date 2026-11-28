const express = require('express');
const database = require('../database');
const valkey = require('../valkey');
const { apiResponse, safeSetCache, safeFlushTag, createActivityNotification, parsePositiveInt } = require('../utils/response');

const router = express.Router();
const MONTH_RE = /^\d{4}-\d{2}$/;

router.get('/api/budgets', async (req, res) => {
    try {
        const { month } = req.query;
        const cacheKey = `sf:budgets:${month || 'all'}`;

        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const budgets = database.getBudgets(month);
        await safeSetCache(cacheKey, budgets, 300);
        apiResponse(res, true, budgets);
    } catch (error) {
        apiResponse(res, false, null, error.message, 500);
    }
});

router.post('/api/budgets', async (req, res) => {
    try {
        const { category_id, amount, month } = req.body;
        const categoryId = parsePositiveInt(category_id);
        const numericAmount = Number(amount);

        if (!categoryId || amount === undefined || !month) {
            return apiResponse(res, false, null, 'category_id, amount, and month are required');
        }
        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
            return apiResponse(res, false, null, 'amount must be greater than 0');
        }
        if (typeof month !== 'string' || !MONTH_RE.test(month.trim())) {
            return apiResponse(res, false, null, 'month must use YYYY-MM format');
        }

        const budget = database.upsertBudget({
            user_id: 1,
            category_id: categoryId,
            amount: numericAmount,
            month: month.trim(),
        });

        await safeFlushTag('budgets');
        await safeFlushTag('budget-health');

        createActivityNotification('budget', 'Budget saved', `Budget of Rs. ${Math.round(numericAmount)} was saved for ${month.trim()}.`);
        apiResponse(res, true, budget);
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.delete('/api/budgets/:id', async (req, res) => {
    try {
        const budgetId = parsePositiveInt(req.params.id);
        if (!budgetId) {
            return apiResponse(res, false, null, 'Invalid budget ID');
        }

        const deleted = database.deleteBudget(budgetId);
        if (!deleted) {
            return apiResponse(res, false, null, 'Budget not found', 404);
        }

        await safeFlushTag('budgets');
        await safeFlushTag('budget-health');
        createActivityNotification('budget', 'Budget deleted', `Budget #${budgetId} was removed.`);
        apiResponse(res, true, { id: budgetId });
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.get('/api/budget-health', async (req, res) => {
    try {
        const { month } = req.query;
        const cacheKey = `sf:budget-health:${month || 'current'}`;

        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const health = database.getBudgetHealth(month);
        await safeSetCache(cacheKey, health, 180);
        apiResponse(res, true, health);
    } catch (error) {
        apiResponse(res, false, null, error.message, 500);
    }
});

router.get('/api/recurring', async (req, res) => {
    try {
        const cacheKey = 'sf:recurring';
        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const recurring = database.getRecurringTransactions();
        await safeSetCache(cacheKey, recurring, 300);
        apiResponse(res, true, recurring);
    } catch {
        apiResponse(res, true, database.getRecurringTransactions());
    }
});

router.post('/api/recurring', async (req, res) => {
    try {
        const { category_id, amount, description, frequency, next_due_date } = req.body;
        const categoryId = parsePositiveInt(category_id);
        const numericAmount = Number(amount);

        if (!categoryId || !amount || !frequency || !next_due_date) {
            return apiResponse(res, false, null, 'All fields are required');
        }
        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
            return apiResponse(res, false, null, 'amount must be greater than 0');
        }
        if (!['daily', 'weekly', 'monthly'].includes(frequency)) {
            return apiResponse(res, false, null, 'frequency must be daily, weekly, or monthly');
        }

        const recurring = database.createRecurringTransaction({
            user_id: 1,
            category_id: categoryId,
            amount: numericAmount,
            description: description || '',
            frequency,
            next_due_date,
        });

        await safeFlushTag('recurring');
        apiResponse(res, true, recurring);
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.delete('/api/recurring/:id', async (req, res) => {
    try {
        const recurringId = parsePositiveInt(req.params.id);
        if (!recurringId) {
            return apiResponse(res, false, null, 'Invalid recurring ID');
        }

        const deleted = database.deleteRecurringTransaction(recurringId);
        if (!deleted) {
            return apiResponse(res, false, null, 'Recurring transaction not found', 404);
        }

        await safeFlushTag('recurring');
        apiResponse(res, true, { id: recurringId });
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

module.exports = router;
