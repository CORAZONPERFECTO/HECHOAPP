"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_AI_BUDGET_CONFIG = exports.WHATSAPP_BUDGET_DOC_ID = exports.AI_BUDGET_USAGE_COLLECTION = exports.AI_BUDGET_CONFIG_COLLECTION = exports.AI_USAGE_LEDGER_COLLECTION = void 0;
exports.estimateGeminiCostUsd = estimateGeminiCostUsd;
exports.getDominicanDateKeys = getDominicanDateKeys;
exports.createFirestoreCostStore = createFirestoreCostStore;
exports.checkAiBudget = checkAiBudget;
exports.recordAiUsage = recordAiUsage;
const admin = require("firebase-admin");
exports.AI_USAGE_LEDGER_COLLECTION = "ai_usage_ledger";
exports.AI_BUDGET_CONFIG_COLLECTION = "ai_budget_config";
exports.AI_BUDGET_USAGE_COLLECTION = "ai_budget_usage";
exports.WHATSAPP_BUDGET_DOC_ID = "whatsapp_ops";
exports.DEFAULT_AI_BUDGET_CONFIG = {
    aiEnabled: true,
    monthlyCapUsd: 25,
    dailyUserCapUsd: 1.5,
    alertThresholds: [0.7, 0.9],
};
/**
 * Reference USD pricing per 1M tokens (Dec 2026 Gemini models).
 */
const MODEL_PRICING_PER_MILLION = {
    "gemini-3.5-flash-lite": { input: 0.15, output: 0.6 },
    "gemini-helium": { input: 1.5, output: 7.5 },
};
function estimateGeminiCostUsd(model, inputTokens, outputTokens) {
    const pricing = MODEL_PRICING_PER_MILLION[model] || MODEL_PRICING_PER_MILLION["gemini-helium"];
    const inCost = (Math.max(0, inputTokens) / 1_000_000) * pricing.input;
    const outCost = (Math.max(0, outputTokens) / 1_000_000) * pricing.output;
    return Math.round((inCost + outCost) * 1_000_000) / 1_000_000;
}
function getDominicanDateKeys(now = new Date()) {
    try {
        const dayKey = new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Santo_Domingo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).format(now);
        return { dayKey, monthKey: dayKey.slice(0, 7) };
    }
    catch {
        const iso = now.toISOString();
        return { dayKey: iso.slice(0, 10), monthKey: iso.slice(0, 7) };
    }
}
function createFirestoreCostStore(db) {
    return {
        async getBudgetConfig() {
            const snap = await db.collection(exports.AI_BUDGET_CONFIG_COLLECTION).doc(exports.WHATSAPP_BUDGET_DOC_ID).get();
            if (!snap.exists)
                return exports.DEFAULT_AI_BUDGET_CONFIG;
            const d = snap.data() || {};
            return {
                aiEnabled: d.aiEnabled !== false,
                monthlyCapUsd: typeof d.monthlyCapUsd === "number" ? d.monthlyCapUsd : exports.DEFAULT_AI_BUDGET_CONFIG.monthlyCapUsd,
                dailyUserCapUsd: typeof d.dailyUserCapUsd === "number" ? d.dailyUserCapUsd : exports.DEFAULT_AI_BUDGET_CONFIG.dailyUserCapUsd,
                alertThresholds: Array.isArray(d.alertThresholds)
                    ? d.alertThresholds.filter((n) => typeof n === "number")
                    : exports.DEFAULT_AI_BUDGET_CONFIG.alertThresholds,
            };
        },
        async getMonthlySpendUsd(monthKey) {
            const snap = await db.collection(exports.AI_BUDGET_USAGE_COLLECTION).doc(`month_${monthKey}`).get();
            return snap.exists ? Number(snap.data()?.totalCostUsd || 0) : 0;
        },
        async getUserDailySpendUsd(uid, dayKey) {
            const snap = await db.collection(exports.AI_BUDGET_USAGE_COLLECTION).doc(`user_${uid}_${dayKey}`).get();
            return snap.exists ? Number(snap.data()?.totalCostUsd || 0) : 0;
        },
        async appendLedgerAndIncrement(entry) {
            const batch = db.batch();
            const ledgerRef = db.collection(exports.AI_USAGE_LEDGER_COLLECTION).doc();
            batch.set(ledgerRef, {
                ...entry,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            const monthRef = db.collection(exports.AI_BUDGET_USAGE_COLLECTION).doc(`month_${entry.monthKey}`);
            batch.set(monthRef, {
                monthKey: entry.monthKey,
                totalCostUsd: admin.firestore.FieldValue.increment(entry.estimatedCostUsd),
                totalCalls: admin.firestore.FieldValue.increment(1),
                totalInputTokens: admin.firestore.FieldValue.increment(entry.inputTokens),
                totalOutputTokens: admin.firestore.FieldValue.increment(entry.outputTokens),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
            const userDayRef = db.collection(exports.AI_BUDGET_USAGE_COLLECTION).doc(`user_${entry.uid}_${entry.dayKey}`);
            batch.set(userDayRef, {
                uid: entry.uid,
                dayKey: entry.dayKey,
                totalCostUsd: admin.firestore.FieldValue.increment(entry.estimatedCostUsd),
                totalCalls: admin.firestore.FieldValue.increment(1),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
            await batch.commit();
        },
    };
}
/**
 * Checks global monthly and per-user daily budgets before allowing a Gemini API call.
 */
async function checkAiBudget(store, uid, now = new Date()) {
    const config = await store.getBudgetConfig();
    const { dayKey, monthKey } = getDominicanDateKeys(now);
    const [monthlySpentUsd, userDailySpentUsd] = await Promise.all([
        store.getMonthlySpendUsd(monthKey),
        store.getUserDailySpendUsd(uid, dayKey),
    ]);
    const ratio = config.monthlyCapUsd > 0 ? monthlySpentUsd / config.monthlyCapUsd : 1;
    const sortedThresholds = [...config.alertThresholds].sort((a, b) => b - a);
    const alertThresholdCrossed = sortedThresholds.find((t) => ratio >= t) ?? null;
    if (!config.aiEnabled) {
        return {
            allowed: false,
            reason: "AI_DISABLED",
            monthlySpentUsd,
            monthlyCapUsd: config.monthlyCapUsd,
            userDailySpentUsd,
            dailyUserCapUsd: config.dailyUserCapUsd,
            alertThresholdCrossed,
        };
    }
    if (monthlySpentUsd >= config.monthlyCapUsd) {
        return {
            allowed: false,
            reason: "MONTHLY_CAP_EXCEEDED",
            monthlySpentUsd,
            monthlyCapUsd: config.monthlyCapUsd,
            userDailySpentUsd,
            dailyUserCapUsd: config.dailyUserCapUsd,
            alertThresholdCrossed: 1,
        };
    }
    if (userDailySpentUsd >= config.dailyUserCapUsd) {
        return {
            allowed: false,
            reason: "USER_DAILY_CAP_EXCEEDED",
            monthlySpentUsd,
            monthlyCapUsd: config.monthlyCapUsd,
            userDailySpentUsd,
            dailyUserCapUsd: config.dailyUserCapUsd,
            alertThresholdCrossed,
        };
    }
    return {
        allowed: true,
        monthlySpentUsd,
        monthlyCapUsd: config.monthlyCapUsd,
        userDailySpentUsd,
        dailyUserCapUsd: config.dailyUserCapUsd,
        alertThresholdCrossed,
    };
}
async function recordAiUsage(store, params) {
    const now = params.now || new Date();
    const { dayKey, monthKey } = getDominicanDateKeys(now);
    const entry = {
        uid: params.uid,
        ticketId: params.ticketId,
        draftKey: params.draftKey,
        model: params.model,
        task: params.task,
        inputTokens: Math.max(0, Math.round(params.inputTokens)),
        outputTokens: Math.max(0, Math.round(params.outputTokens)),
        estimatedCostUsd: estimateGeminiCostUsd(params.model, params.inputTokens, params.outputTokens),
        dayKey,
        monthKey,
        createdAtIso: now.toISOString(),
    };
    await store.appendLedgerAndIncrement(entry);
    return entry;
}
//# sourceMappingURL=cost-guard.js.map