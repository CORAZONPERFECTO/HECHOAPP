import * as admin from "firebase-admin";
import { computeMissingFields } from "./draft-schema";
import { TechnicalReportDraft, WhatsappSessionDoc } from "./types";

export const WHATSAPP_SESSIONS_COLLECTION = "whatsapp_sessions";
export const WHATSAPP_DRAFTS_SUBCOLLECTION = "drafts";

const OPEN_DRAFT_STATUSES = new Set<TechnicalReportDraft["status"]>([
    "COLLECTING",
    "PAUSED",
    "AWAITING_CONFIRMATION",
]);

export interface SessionStore {
    getSession(uid: string): Promise<WhatsappSessionDoc | null>;
    saveSession(session: WhatsappSessionDoc): Promise<void>;
    getDraft(uid: string, draftKey: string): Promise<TechnicalReportDraft | null>;
    saveDraft(draft: TechnicalReportDraft): Promise<void>;
    listDrafts(uid: string): Promise<TechnicalReportDraft[]>;
}

/**
 * Strips `undefined` keys recursively so Firestore never rejects optional nested draft fields.
 */
function stripUndefined<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((item) => stripUndefined(item)) as unknown as T;
    }
    if (value && typeof value === "object") {
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (v !== undefined) {
                clean[k] = stripUndefined(v);
            }
        }
        return clean as T;
    }
    return value;
}

export function createFirestoreSessionStore(db: FirebaseFirestore.Firestore): SessionStore {
    return {
        async getSession(uid) {
            const snap = await db.collection(WHATSAPP_SESSIONS_COLLECTION).doc(uid).get();
            if (!snap.exists) return null;
            return snap.data() as WhatsappSessionDoc;
        },
        async saveSession(session) {
            await db
                .collection(WHATSAPP_SESSIONS_COLLECTION)
                .doc(session.uid)
                .set(
                    {
                        ...stripUndefined(session),
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    },
                    { merge: true }
                );
        },
        async getDraft(uid, draftKey) {
            const snap = await db
                .collection(WHATSAPP_SESSIONS_COLLECTION)
                .doc(uid)
                .collection(WHATSAPP_DRAFTS_SUBCOLLECTION)
                .doc(draftKey)
                .get();
            if (!snap.exists) return null;
            return snap.data() as TechnicalReportDraft;
        },
        async saveDraft(draft) {
            await db
                .collection(WHATSAPP_SESSIONS_COLLECTION)
                .doc(draft.uid)
                .collection(WHATSAPP_DRAFTS_SUBCOLLECTION)
                .doc(draft.draftKey)
                .set(
                    {
                        ...stripUndefined(draft),
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    },
                    { merge: true }
                );
        },
        async listDrafts(uid) {
            const snap = await db
                .collection(WHATSAPP_SESSIONS_COLLECTION)
                .doc(uid)
                .collection(WHATSAPP_DRAFTS_SUBCOLLECTION)
                .limit(30)
                .get();
            return snap.docs.map((d) => d.data() as TechnicalReportDraft);
        },
    };
}

export async function getOrCreateSession(
    store: SessionStore,
    uid: string,
    nowIso: string = new Date().toISOString()
): Promise<WhatsappSessionDoc> {
    const existing = await store.getSession(uid);
    if (existing) return existing;

    const fresh: WhatsappSessionDoc = {
        uid,
        activeDraftKey: null,
        state: "IDLE",
        pendingTextBuffer: null,
        disambiguationCandidateIds: [],
        updatedAtIso: nowIso,
    };
    await store.saveSession(fresh);
    return fresh;
}

export async function listOpenDrafts(store: SessionStore, uid: string): Promise<TechnicalReportDraft[]> {
    const all = await store.listDrafts(uid);
    return all
        .filter((d) => OPEN_DRAFT_STATUSES.has(d.status))
        .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
}

/**
 * Pauses the currently active draft without losing any collected fields, returning session to IDLE.
 */
export async function pauseActiveDraft(
    store: SessionStore,
    session: WhatsappSessionDoc,
    nowIso: string = new Date().toISOString()
): Promise<{ session: WhatsappSessionDoc; pausedDraft: TechnicalReportDraft | null }> {
    let pausedDraft: TechnicalReportDraft | null = null;

    if (session.activeDraftKey) {
        const current = await store.getDraft(session.uid, session.activeDraftKey);
        if (current && OPEN_DRAFT_STATUSES.has(current.status)) {
            pausedDraft = {
                ...current,
                status: "PAUSED",
                correctionMode: false,
                updatedAtIso: nowIso,
            };
            await store.saveDraft(pausedDraft);
        }
    }

    const nextSession: WhatsappSessionDoc = {
        ...session,
        activeDraftKey: null,
        state: "IDLE",
        pendingTextBuffer: null,
        disambiguationCandidateIds: [],
        updatedAtIso: nowIso,
    };
    await store.saveSession(nextSession);

    return { session: nextSession, pausedDraft };
}

/**
 * Switches focus to a target draft, automatically pausing any other open active draft
 * so data across multiple open orders is never mixed.
 */
export async function focusDraft(
    store: SessionStore,
    session: WhatsappSessionDoc,
    targetDraft: TechnicalReportDraft,
    nowIso: string = new Date().toISOString()
): Promise<{
    session: WhatsappSessionDoc;
    draft: TechnicalReportDraft;
    autoPausedDraft: TechnicalReportDraft | null;
}> {
    let autoPausedDraft: TechnicalReportDraft | null = null;

    if (session.activeDraftKey && session.activeDraftKey !== targetDraft.draftKey) {
        const prev = await store.getDraft(session.uid, session.activeDraftKey);
        if (prev && OPEN_DRAFT_STATUSES.has(prev.status)) {
            autoPausedDraft = {
                ...prev,
                status: "PAUSED",
                correctionMode: false,
                updatedAtIso: nowIso,
            };
            await store.saveDraft(autoPausedDraft);
        }
    }

    const missingFields = computeMissingFields(targetDraft);
    const nextStatus: TechnicalReportDraft["status"] =
        missingFields.length === 0 ? "AWAITING_CONFIRMATION" : "COLLECTING";

    const focusedDraft: TechnicalReportDraft = {
        ...targetDraft,
        status: nextStatus,
        missingFields,
        lastAskedField: missingFields[0] || null,
        updatedAtIso: nowIso,
    };
    await store.saveDraft(focusedDraft);

    const nextSession: WhatsappSessionDoc = {
        ...session,
        activeDraftKey: focusedDraft.draftKey,
        state: nextStatus === "AWAITING_CONFIRMATION" ? "AWAITING_CONFIRMATION" : "COLLECTING",
        pendingTextBuffer: null,
        disambiguationCandidateIds: [],
        updatedAtIso: nowIso,
    };
    await store.saveSession(nextSession);

    return { session: nextSession, draft: focusedDraft, autoPausedDraft };
}

export async function cancelActiveDraft(
    store: SessionStore,
    session: WhatsappSessionDoc,
    nowIso: string = new Date().toISOString()
): Promise<{ session: WhatsappSessionDoc; cancelledDraft: TechnicalReportDraft | null }> {
    let cancelledDraft: TechnicalReportDraft | null = null;

    if (session.activeDraftKey) {
        const current = await store.getDraft(session.uid, session.activeDraftKey);
        if (current && OPEN_DRAFT_STATUSES.has(current.status)) {
            cancelledDraft = {
                ...current,
                status: "CANCELLED",
                correctionMode: false,
                updatedAtIso: nowIso,
            };
            await store.saveDraft(cancelledDraft);
        }
    }

    const nextSession: WhatsappSessionDoc = {
        ...session,
        activeDraftKey: null,
        state: "IDLE",
        pendingTextBuffer: null,
        disambiguationCandidateIds: [],
        updatedAtIso: nowIso,
    };
    await store.saveSession(nextSession);

    return { session: nextSession, cancelledDraft };
}

/**
 * Deterministic validation gate before marking a draft `READY_FOR_WRITE` (Phase 4 persistence boundary).
 */
export async function markDraftReadyForWrite(
    store: SessionStore,
    session: WhatsappSessionDoc,
    draft: TechnicalReportDraft,
    nowIso: string = new Date().toISOString()
): Promise<{
    ok: boolean;
    missingFields: TechnicalReportDraft["missingFields"];
    session: WhatsappSessionDoc;
    draft: TechnicalReportDraft;
}> {
    const missingFields = computeMissingFields(draft);
    if (missingFields.length > 0) {
        const updatedDraft: TechnicalReportDraft = {
            ...draft,
            status: "COLLECTING",
            missingFields,
            lastAskedField: missingFields[0],
            updatedAtIso: nowIso,
        };
        await store.saveDraft(updatedDraft);
        const updatedSession: WhatsappSessionDoc = {
            ...session,
            activeDraftKey: updatedDraft.draftKey,
            state: "COLLECTING",
            updatedAtIso: nowIso,
        };
        await store.saveSession(updatedSession);
        return { ok: false, missingFields, session: updatedSession, draft: updatedDraft };
    }

    const readyDraft: TechnicalReportDraft = {
        ...draft,
        status: "READY_FOR_WRITE",
        missingFields: [],
        lastAskedField: null,
        correctionMode: false,
        updatedAtIso: nowIso,
    };
    await store.saveDraft(readyDraft);

    const nextSession: WhatsappSessionDoc = {
        ...session,
        activeDraftKey: null,
        state: "IDLE",
        pendingTextBuffer: null,
        disambiguationCandidateIds: [],
        updatedAtIso: nowIso,
    };
    await store.saveSession(nextSession);

    return { ok: true, missingFields: [], session: nextSession, draft: readyDraft };
}
