"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WHATSAPP_DRAFTS_SUBCOLLECTION = exports.WHATSAPP_SESSIONS_COLLECTION = void 0;
exports.createFirestoreSessionStore = createFirestoreSessionStore;
exports.getOrCreateSession = getOrCreateSession;
exports.listOpenDrafts = listOpenDrafts;
exports.pauseActiveDraft = pauseActiveDraft;
exports.focusDraft = focusDraft;
exports.cancelActiveDraft = cancelActiveDraft;
exports.markDraftReadyForWrite = markDraftReadyForWrite;
const admin = require("firebase-admin");
const draft_schema_1 = require("./draft-schema");
exports.WHATSAPP_SESSIONS_COLLECTION = "whatsapp_sessions";
exports.WHATSAPP_DRAFTS_SUBCOLLECTION = "drafts";
const OPEN_DRAFT_STATUSES = new Set([
    "COLLECTING",
    "PAUSED",
    "AWAITING_CONFIRMATION",
]);
/**
 * Strips `undefined` keys recursively so Firestore never rejects optional nested draft fields.
 */
function stripUndefined(value) {
    if (Array.isArray(value)) {
        return value.map((item) => stripUndefined(item));
    }
    if (value && typeof value === "object") {
        const clean = {};
        for (const [k, v] of Object.entries(value)) {
            if (v !== undefined) {
                clean[k] = stripUndefined(v);
            }
        }
        return clean;
    }
    return value;
}
function createFirestoreSessionStore(db) {
    return {
        async getSession(uid) {
            const snap = await db.collection(exports.WHATSAPP_SESSIONS_COLLECTION).doc(uid).get();
            if (!snap.exists)
                return null;
            return snap.data();
        },
        async saveSession(session) {
            await db
                .collection(exports.WHATSAPP_SESSIONS_COLLECTION)
                .doc(session.uid)
                .set({
                ...stripUndefined(session),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
        },
        async getDraft(uid, draftKey) {
            const snap = await db
                .collection(exports.WHATSAPP_SESSIONS_COLLECTION)
                .doc(uid)
                .collection(exports.WHATSAPP_DRAFTS_SUBCOLLECTION)
                .doc(draftKey)
                .get();
            if (!snap.exists)
                return null;
            return snap.data();
        },
        async saveDraft(draft) {
            await db
                .collection(exports.WHATSAPP_SESSIONS_COLLECTION)
                .doc(draft.uid)
                .collection(exports.WHATSAPP_DRAFTS_SUBCOLLECTION)
                .doc(draft.draftKey)
                .set({
                ...stripUndefined(draft),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
        },
        async listDrafts(uid) {
            const snap = await db
                .collection(exports.WHATSAPP_SESSIONS_COLLECTION)
                .doc(uid)
                .collection(exports.WHATSAPP_DRAFTS_SUBCOLLECTION)
                .limit(30)
                .get();
            return snap.docs.map((d) => d.data());
        },
    };
}
async function getOrCreateSession(store, uid, nowIso = new Date().toISOString()) {
    const existing = await store.getSession(uid);
    if (existing)
        return existing;
    const fresh = {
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
async function listOpenDrafts(store, uid) {
    const all = await store.listDrafts(uid);
    return all
        .filter((d) => OPEN_DRAFT_STATUSES.has(d.status))
        .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
}
/**
 * Pauses the currently active draft without losing any collected fields, returning session to IDLE.
 */
async function pauseActiveDraft(store, session, nowIso = new Date().toISOString()) {
    let pausedDraft = null;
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
    const nextSession = {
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
async function focusDraft(store, session, targetDraft, nowIso = new Date().toISOString()) {
    let autoPausedDraft = null;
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
    const missingFields = (0, draft_schema_1.computeMissingFields)(targetDraft);
    const nextStatus = missingFields.length === 0 ? "AWAITING_CONFIRMATION" : "COLLECTING";
    const focusedDraft = {
        ...targetDraft,
        status: nextStatus,
        missingFields,
        lastAskedField: missingFields[0] || null,
        updatedAtIso: nowIso,
    };
    await store.saveDraft(focusedDraft);
    const nextSession = {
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
async function cancelActiveDraft(store, session, nowIso = new Date().toISOString()) {
    let cancelledDraft = null;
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
    const nextSession = {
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
async function markDraftReadyForWrite(store, session, draft, nowIso = new Date().toISOString()) {
    const missingFields = (0, draft_schema_1.computeMissingFields)(draft);
    if (missingFields.length > 0) {
        const updatedDraft = {
            ...draft,
            status: "COLLECTING",
            missingFields,
            lastAskedField: missingFields[0],
            updatedAtIso: nowIso,
        };
        await store.saveDraft(updatedDraft);
        const updatedSession = {
            ...session,
            activeDraftKey: updatedDraft.draftKey,
            state: "COLLECTING",
            updatedAtIso: nowIso,
        };
        await store.saveSession(updatedSession);
        return { ok: false, missingFields, session: updatedSession, draft: updatedDraft };
    }
    const readyDraft = {
        ...draft,
        status: "READY_FOR_WRITE",
        missingFields: [],
        lastAskedField: null,
        correctionMode: false,
        updatedAtIso: nowIso,
    };
    await store.saveDraft(readyDraft);
    const nextSession = {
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
//# sourceMappingURL=session-store.js.map