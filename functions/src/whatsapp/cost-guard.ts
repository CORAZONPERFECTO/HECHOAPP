import * as admin from "firebase-admin";
import { AiBudgetConfig, AiUsageLedgerEntry } from "./types";

export const AI_USAGE_LEDGER_COLLECTION = "ai_usage_ledger";
export const AI_BUDGET_CONFIG_COLLECTION = "ai_budget_config";
export const AI_BUDGET_USAGE_COLLECTION = "ai_budget_usage";
export const WHATSAPP_BUDGET_DOC_ID = "whatsapp_ops";

export const DEFAULT_AI_BUDGET_CONFIG: AiBudgetConfig = {
    aiEnabled: true,
    monthlyCapUsd: 25,
    dailyUserCapUsd: 1.5,
    alertThresholds: [0.7, 0.9],
};

/**
 * Reference USD pricing per 1M tokens (Dec 2026 Gemini models).
 */
const MODEL_PRICING_PER_MILLION: Record<string, { input: number; output: number }> = {
    "gemini-3.5-flash-lite": { input: 0.15, output: 0.6 },
    "gemini-helium": { input: 1.5, output: 7.5 },
};

export function estimateGeminiCostUsd(
    model: string,
    inputTokens: number,
    outputTokens: number
): number {
    const pricing = MODEL_PRICING_PER_MILLION[model] || MODEL_PRICING_PER_MILLION["gemini-helium"];
    const inCost = (Math.max(0, inputTokens) / 1_000_000) * pricing.input;
    const outCost = (Math.max(0, outputTokens) / 1_000_000) * pricing.output;
    return Math.round((inCost + outCost) * 1_000_000) / 1_000_000;
}

export function getDominicanDateKeys(now: Date = new Date()): { dayKey: string; monthKey: string } {
    try {
        const dayKey = new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Santo_Domingo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).format(now);
        return { dayKey, monthKey: dayKey.slice(0, 7) };
    } catch {
        const iso = now.toISOString();
        return { dayKey: iso.slice(0, 10), monthKey: iso.slice(0, 7) };
    }
}

export interface CostStore {
    getBudgetConfig(): Promise<AiBudgetConfig>;
    getMonthlySpendUsd(monthKey: string): Promise<number>;
    getUserDailySpendUsd(uid: string, dayKey: string): Promise<number>;
    appendLedgerAndIncrement(entry: AiUsageLedgerEntry): Promise<void>;
}

export function createFirestoreCostStore(db: FirebaseFirestore.Firestore): CostStore {
    return {
        async getBudgetConfig() {
            const snap = await db.collection(AI_BUDGET_CONFIG_COLLECTION).doc(WHATSAPP_BUDGET_DOC_ID).get();
            if (!snap.exists) return DEFAULT_AI_BUDGET_CONFIG;
            const d = snap.data() || {};
            return {
                aiEnabled: d.aiEnabled !== false,
                monthlyCapUsd: typeof d.monthlyCapUsd === "number" ? d.monthlyCapUsd : DEFAULT_AI_BUDGET_CONFIG.monthlyCapUsd,
                dailyUserCapUsd:
                    typeof d.dailyUserCapUsd === "number" ? d.dailyUserCapUsd : DEFAULT_AI_BUDGET_CONFIG.dailyUserCapUsd,
                alertThresholds: Array.isArray(d.alertThresholds)
                    ? d.alertThresholds.filter((n: unknown): n is number => typeof n === "number")
                    : DEFAULT_AI_BUDGET_CONFIG.alertThresholds,
            };
        },
        async getMonthlySpendUsd(monthKey) {
            const snap = await db.collection(AI_BUDGET_USAGE_COLLECTION).doc(`month_${monthKey}`).get();
            return snap.exists ? Number(snap.data()?.totalCostUsd || 0) : 0;
        },
        async getUserDailySpendUsd(uid, dayKey) {
            const snap = await db.collection(AI_BUDGET_USAGE_COLLECTION).doc(`user_${uid}_${dayKey}`).get();
            return snap.exists ? Number(snap.data()?.totalCostUsd || 0) : 0;
        },
        async appendLedgerAndIncrement(entry) {
            const batch = db.batch();
            const ledgerRef = db.collection(AI_USAGE_LEDGER_COLLECTION).doc();
            batch.set(ledgerRef, {
                ...entry,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            const monthRef = db.collection(AI_BUDGET_USAGE_COLLECTION).doc(`month_${entry.monthKey}`);
            batch.set(
                monthRef,
                {
                    monthKey: entry.monthKey,
                    totalCostUsd: admin.firestore.FieldValue.increment(entry.estimatedCostUsd),
                    totalCalls: admin.firestore.FieldValue.increment(1),
                    totalInputTokens: admin.firestore.FieldValue.increment(entry.inputTokens),
                    totalOutputTokens: admin.firestore.FieldValue.increment(entry.outputTokens),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                },
                { merge: true }
            );

            const userDayRef = db.collection(AI_BUDGET_USAGE_COLLECTION).doc(`user_${entry.uid}_${entry.dayKey}`);
            batch.set(
                userDayRef,
                {
                    uid: entry.uid,
                    dayKey: entry.dayKey,
                    totalCostUsd: admin.firestore.FieldValue.increment(entry.estimatedCostUsd),
                    totalCalls: admin.firestore.FieldValue.increment(1),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                },
                { merge: true }
            );

            await batch.commit();
        },
    };
}

export interface BudgetCheckResult {
    allowed: boolean;
    reason?: "AI_DISABLED" | "MONTHLY_CAP_EXCEEDED" | "USER_DAILY_CAP_EXCEEDED";
    monthlySpentUsd: number;
    monthlyCapUsd: number;
    userDailySpentUsd: number;
    dailyUserCapUsd: number;
    alertThresholdCrossed: number | null;
}

/**
 * Checks global monthly and per-user daily budgets before allowing a Gemini API call.
 */
export async function checkAiBudget(
    store: CostStore,
    uid: string,
    now: Date = new Date()
): Promise<BudgetCheckResult> {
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

export async function recordAiUsage(
    store: CostStore,
    params: {
        uid: string;
        ticketId: string | null;
        draftKey: string | null;
        model: string;
        task: "EXTRACT_REPORT" | "SUMMARIZE_DRAFT";
        inputTokens: number;
        outputTokens: number;
        now?: Date;
    }
): Promise<AiUsageLedgerEntry> {
    const now = params.now || new Date();
    const { dayKey, monthKey } = getDominicanDateKeys(now);
    const entry: AiUsageLedgerEntry = {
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
