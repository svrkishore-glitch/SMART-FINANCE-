const express = require('express');
const Groq = require('groq-sdk');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const multer = require('multer');
const database = require('../database');
const valkey = require('../valkey');
const { apiResponse, safeSetCache, getCurrentMonth } = require('../utils/response');

const router = express.Router();
const groq = process.env.GROQ_API_KEY ? new Groq({ apiKey: process.env.GROQ_API_KEY }) : null;
const genAI = process.env.GEMINI_API_KEY ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY) : null;

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
});

function buildFinanceAdvisorPrompt({ month, summary, trend, breakdown, userName }) {
    return `You are a personal finance advisor for an Indian college student named ${userName}.
Their financial data this month (${month}): ${JSON.stringify(summary)}
Category breakdown: ${JSON.stringify(breakdown)}
Six-month trend: ${JSON.stringify(trend)}
Answer concisely. Use Rs. for amounts. Be practical.
Always refer to the user as ${userName}, but you MUST also use creative, finance-themed nicknames occasionally (like "Budget Boss ${userName}" or "Chai-Expert ${userName}").
If the user asks about a category, use the category names and totals from the JSON.
Do not invent transactions or amounts that are not present in the data.`;
}

router.post('/api/suggest-category', async (req, res) => {
    try {
        const { description, type } = req.body;
        if (!description || typeof description !== 'string' || !description.trim()) {
            return apiResponse(res, false, null, 'description is required');
        }
        if (!genAI) {
            return apiResponse(res, false, null, 'GEMINI_API_KEY is not configured.', 503);
        }

        let categories = database.getAllCategories();
        if (type) categories = categories.filter((c) => c.type === type);

        const categoryNames = categories.map((c) => c.name).join(', ');
        const prompt = `Given this transaction description: "${description}"\nAnd these available categories: ${categoryNames}\nReturn ONLY the most likely category name. No explanation.`;

        const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
        const result = await model.generateContent(prompt);
        const suggestedName = result.response.text().trim();
        const suggestedCategory = categories.find((c) => c.name.toLowerCase() === suggestedName.toLowerCase());

        apiResponse(res, true, {
            category_id: suggestedCategory ? suggestedCategory.id : null,
            category_name: suggestedName,
        });
    } catch (error) {
        console.error('Category suggestion error:', error);
        apiResponse(res, false, null, error.message, 502);
    }
});

router.get('/api/roast', async (req, res) => {
    try {
        const { month } = req.query;
        if (!month) {
            return apiResponse(res, false, null, 'month parameter is required (YYYY-MM)');
        }

        const cacheKey = `sf:ai:roast:${month}`;
        const cached = await valkey.getCache(cacheKey);
        if (cached) return apiResponse(res, true, cached);

        if (!groq) {
            return apiResponse(res, false, null, 'GROQ_API_KEY is not configured.', 503);
        }

        const breakdown = database.getCategoryBreakdown(month);
        const health = database.getBudgetHealth(month);
        const user = database.getUserById(1);
        const userName = user ? user.name : 'Irfan';

        const prompt = `You are a brutally honest but funny financial advisor.
The user's real name is ${userName}.
Roast ${userName}'s spending for ${month}:
${JSON.stringify(breakdown)}
Budget status: ${JSON.stringify(health)}
Rules for the roast:
1. Always refer to the user by their real name, ${userName}, when mentioning them.
2. YOU MUST ALSO give them a funny, slightly insulting nickname based on their name or their spending habits.
3. Write 3-4 punchy sentences. Use Rs. Be specific, funny, and actionable.`;

        const completion = await groq.chat.completions.create({
            model: 'llama-3.1-8b-instant',
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.85,
            max_tokens: 500,
        });

        const roast = completion.choices[0].message.content.trim();
        const result = { roast, month };
        await safeSetCache(cacheKey, result, 86400);
        apiResponse(res, true, result);
    } catch (error) {
        console.error('Roast error:', error);
        apiResponse(res, false, null, error.message, 502);
    }
});

router.get('/api/predict-alerts', async (req, res) => {
    try {
        const month = getCurrentMonth();
        const cacheKey = `sf:ai:predict:${month}`;
        const cached = await valkey.getCache(cacheKey);
        if (cached) return apiResponse(res, true, cached);

        if (!groq) {
            return apiResponse(res, false, null, 'GROQ_API_KEY is not configured.', 503);
        }

        const health = database.getBudgetHealth(month);
        if (health.length === 0) return apiResponse(res, true, []);

        const history = database.getCategoryHistory(3);
        const dayOfMonth = database.getCurrentMonthDay();
        const totalDays = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();

        const prompt = `You are a financial predictor. Given 3 months of spending history and current month's partial data, predict which categories will exceed budget.
Current Date: Day ${dayOfMonth} of ${totalDays}
Budgets & Current Spend: ${JSON.stringify(health)}
Historical Spend (last 3 months): ${JSON.stringify(history)}
Return ONLY a JSON object {"alerts": [{ "category": "name", "predicted_total": 123, "budget": 100, "risk": "high"|"medium", "reason": "short explanation" }]}.`;

        const completion = await groq.chat.completions.create({
            model: 'llama-3.1-8b-instant',
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.1,
            response_format: { type: 'json_object' },
        });

        const prediction = JSON.parse(completion.choices[0].message.content.trim());
        const alerts = Array.isArray(prediction)
            ? prediction
            : prediction.alerts || prediction.risks || prediction.data || Object.values(prediction).find(Array.isArray) || [];

        await safeSetCache(cacheKey, alerts, 86400);
        apiResponse(res, true, alerts);
    } catch (error) {
        console.error('Prediction error:', error);
        apiResponse(res, false, null, error.message, 502);
    }
});

router.post('/api/chat', async (req, res) => {
    try {
        const { message, month, stream } = req.body;
        const chatMonth = month || getCurrentMonth();
        if (!message || typeof message !== 'string' || !message.trim()) {
            return apiResponse(res, false, null, 'message is required');
        }
        if (!groq) {
            return apiResponse(res, false, null, 'GROQ_API_KEY is not configured. Add it to .env to enable the AI advisor.', 503);
        }

        const summary = database.getMonthlySummary(chatMonth) || { month: chatMonth, total_income: 0, total_expense: 0, savings: 0 };
        const trend = database.getTrendData(6).reverse();
        const breakdown = database.getCategoryBreakdown(chatMonth);
        const monthlyExpenseByCategory = database.getExpenseByCategory(chatMonth);
        const user = database.getUserById(1);

        const systemPrompt = buildFinanceAdvisorPrompt({
            month: chatMonth,
            summary,
            trend,
            breakdown: { top_categories: breakdown, this_month_by_category: monthlyExpenseByCategory },
            userName: user ? user.name : 'Irfan',
        });

        const historyKey = 'sf:ai:chat:history';
        const history = (await valkey.getCache(historyKey)) || [];
        const messages = [{ role: 'system', content: systemPrompt }, ...history, { role: 'user', content: message.trim() }];

        const completionParams = {
            model: 'llama-3.3-70b-versatile',
            messages,
            temperature: stream ? 1 : 0.35,
            top_p: 1,
            max_completion_tokens: stream ? 1024 : 450,
            stream: Boolean(stream),
        };

        if (stream) {
            const completionStream = await groq.chat.completions.create(completionParams);
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-transform');
            res.setHeader('X-Accel-Buffering', 'no');

            let fullAnswer = '';
            for await (const chunk of completionStream) {
                const token = chunk.choices?.[0]?.delta?.content || '';
                if (token) {
                    fullAnswer += token;
                    res.write(token);
                }
            }
            const newHistory = [...history, { role: 'user', content: message.trim() }, { role: 'assistant', content: fullAnswer }].slice(-10);
            await safeSetCache(historyKey, newHistory, 1800);
            return res.end();
        }

        const completion = await groq.chat.completions.create(completionParams);
        const answer = completion.choices?.[0]?.message?.content?.trim();
        const newHistory = [...history, { role: 'user', content: message.trim() }, { role: 'assistant', content: answer }].slice(-10);
        await safeSetCache(historyKey, newHistory, 1800);

        apiResponse(res, true, {
            answer: answer || 'I could not generate an answer from the current financial data.',
            month: chatMonth,
            model: 'llama-3.3-70b-versatile',
        });
    } catch (error) {
        console.error('Chat advisor error:', error);
        const isAuthError = error.status === 401 || error.code === 'invalid_api_key' || error.error?.code === 'invalid_api_key';
        apiResponse(
            res,
            false,
            null,
            isAuthError
                ? 'Groq rejected the API key. Update GROQ_API_KEY in .env to enable the AI advisor.'
                : 'The AI advisor is unavailable right now. Please try again in a moment.',
            isAuthError ? 503 : 500
        );
    }
});

router.post('/api/ocr-receipt', upload.single('receipt'), async (req, res) => {
    try {
        if (!req.file) return apiResponse(res, false, null, 'No file uploaded');
        if (!genAI) return apiResponse(res, false, null, 'GEMINI_API_KEY is not configured.', 503);

        const categories = database.getAllCategories();
        const model = genAI.getGenerativeModel({
            model: 'gemini-1.5-flash',
            generationConfig: { responseMimeType: 'application/json' },
        });

        const prompt = `Extract transaction details from this UPI payment screenshot.
Return JSON {"amount": number, "merchant_name": "string", "date": "YYYY-MM-DD", "suggested_category_id": number | null}.
Categories: ${JSON.stringify(categories.map((c) => ({ id: c.id, name: c.name, type: c.type })))}
If unreadable, return {"error": "Could not read receipt"}.`;

        const imagePart = {
            inlineData: {
                data: req.file.buffer.toString('base64'),
                mimeType: req.file.mimetype,
            },
        };

        const result = await model.generateContent([prompt, imagePart]);
        const extractedData = JSON.parse(result.response.text().trim());
        if (extractedData.error) return apiResponse(res, false, null, extractedData.error);
        apiResponse(res, true, extractedData);
    } catch (error) {
        console.error('OCR Error:', error);
        apiResponse(res, false, null, 'Failed to process receipt. Please ensure it is a clear screenshot of a UPI payment.');
    }
});

module.exports = router;
