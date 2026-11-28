const express = require('express');
const database = require('../database');
const valkey = require('../valkey');
const { apiResponse, safeSetCache, safeFlushTag, createActivityNotification, parsePositiveInt } = require('../utils/response');

const router = express.Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function invalidateTransactionCaches() {
    await safeFlushTag('transactions');
    await safeFlushTag('summary');
    await safeFlushTag('recent');
    await safeFlushTag('breakdown');
    await safeFlushTag('expense-cat');
    await safeFlushTag('trend');
    await safeFlushTag('budget-health');
    await safeFlushTag('ai');
}

router.get('/api/categories', async (req, res) => {
    try {
        const cacheKey = 'sf:categories';
        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const categories = database.getAllCategories();
        await safeSetCache(cacheKey, categories, 3600);
        apiResponse(res, true, categories);
    } catch {
        const categories = database.getAllCategories();
        apiResponse(res, true, categories);
    }
});

router.get('/api/transactions', async (req, res) => {
    try {
        const { month, category_id, page, limit } = req.query;
        const parsedPage = page ? parsePositiveInt(page) : 1;
        const parsedLimit = limit ? parsePositiveInt(limit) : 10;
        const parsedCategoryId = category_id ? parsePositiveInt(category_id) : undefined;

        if ((page && !parsedPage) || (limit && !parsedLimit) || (category_id && !parsedCategoryId)) {
            return apiResponse(res, false, null, 'page, limit, and category_id must be positive integers');
        }

        const cacheKey = `sf:transactions:${month || 'all'}:${parsedPage}:${parsedLimit}:${parsedCategoryId || 'all'}`;
        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const result = database.getTransactions({
            month,
            category_id: parsedCategoryId,
            page: parsedPage,
            limit: parsedLimit,
        });

        await safeSetCache(cacheKey, result, 120);
        apiResponse(res, true, result);
    } catch (error) {
        apiResponse(res, false, null, error.message, 500);
    }
});

router.post('/api/transactions', async (req, res) => {
    try {
        const { category_id, amount, description, date } = req.body;
        const categoryId = parsePositiveInt(category_id);
        const numericAmount = Number(amount);

        if (!categoryId || amount === undefined || !date) {
            return apiResponse(res, false, null, 'category_id, amount, and date are required');
        }
        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
            return apiResponse(res, false, null, 'amount must be a finite number greater than 0');
        }
        if (typeof date !== 'string' || !DATE_RE.test(date.trim())) {
            return apiResponse(res, false, null, 'date must use YYYY-MM-DD format');
        }
        if (!database.getCategoryById(categoryId)) {
            return apiResponse(res, false, null, `Category ${categoryId} not found`, 404);
        }

        const transaction = database.createTransaction({
            user_id: 1,
            category_id: categoryId,
            amount: numericAmount,
            description: typeof description === 'string' ? description.trim() : '',
            date: date.trim(),
        });

        await invalidateTransactionCaches();
        createActivityNotification('transaction', 'Transaction added', `Rs. ${Math.round(numericAmount)} was recorded for ${date.trim()}.`);
        res.status(201).json({ success: true, data: transaction });
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.put('/api/transactions/:id', async (req, res) => {
    try {
        const txId = parsePositiveInt(req.params.id);
        if (!txId) {
            return apiResponse(res, false, null, 'Invalid transaction ID');
        }

        const { category_id, amount, description, date } = req.body;
        const categoryId = parsePositiveInt(category_id);
        const numericAmount = Number(amount);

        if (!categoryId || amount === undefined || !date) {
            return apiResponse(res, false, null, 'category_id, amount, and date are required');
        }
        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
            return apiResponse(res, false, null, 'amount must be a finite number greater than 0');
        }
        if (typeof date !== 'string' || !DATE_RE.test(date.trim())) {
            return apiResponse(res, false, null, 'date must use YYYY-MM-DD format');
        }
        if (!database.getCategoryById(categoryId)) {
            return apiResponse(res, false, null, `Category ${categoryId} not found`, 404);
        }

        const updated = database.updateTransaction(txId, {
            category_id: categoryId,
            amount: numericAmount,
            description: typeof description === 'string' ? description.trim() : '',
            date: date.trim(),
        });

        if (!updated) {
            return apiResponse(res, false, null, 'Transaction not found', 404);
        }

        await invalidateTransactionCaches();
        createActivityNotification('transaction', 'Transaction updated', `Transaction #${txId} was updated.`);
        apiResponse(res, true, { id: txId });
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.delete('/api/transactions/:id', async (req, res) => {
    try {
        const txId = parsePositiveInt(req.params.id);
        if (!txId) {
            return apiResponse(res, false, null, 'Invalid transaction ID');
        }

        const deleted = database.deleteTransaction(txId);
        if (!deleted) {
            return apiResponse(res, false, null, 'Transaction not found', 404);
        }

        await invalidateTransactionCaches();
        createActivityNotification('transaction', 'Transaction deleted', `Transaction #${txId} was removed.`);
        apiResponse(res, true, { id: txId });
    } catch (error) {
        apiResponse(res, false, null, error.message);
    }
});

router.get('/api/recent-transactions', async (req, res) => {
    try {
        const limit = parsePositiveInt(req.query.limit) || 5;
        const cacheKey = `sf:recent:${limit}`;

        const cached = await valkey.getCache(cacheKey);
        if (cached) {
            return apiResponse(res, true, cached);
        }

        const transactions = database.getRecentTransactions(limit);
        await safeSetCache(cacheKey, transactions, 60);
        apiResponse(res, true, transactions);
    } catch {
        const limit = parsePositiveInt(req.query.limit) || 5;
        apiResponse(res, true, database.getRecentTransactions(limit));
    }
});

module.exports = router;
