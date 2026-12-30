import * as admin from "firebase-admin";
import { ParsedInboundMessage, WhatsappInboxDocument, WhatsappOpsEventType } from "./types";

export const WHATSAPP_INBOX_COLLECTION = "whatsapp_inbox";
export const WHATSAPP_OPS_LOGS_COLLECTION = "whatsapp_ops_logs";

/**
 * Minimal Firestore-like interface so idempotency logic can be unit-tested cleanly without an emulator.
 */
export interface InboxStore {
    createInboxDoc(wamid: string, data: WhatsappInboxDocument): Promise<void>;
    addAuditLog(entry: Record<string, unknown>): Promise<void>;
}

export function isAlreadyExistsError(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const e = err as { code?: unknown; message?: unknown };
    if (e.code === 6 || e.code === "already-exists" || e.code === "ALREADY_EXISTS") {
        return true;
    }
    return typeof e.message === "string" && e.message.toUpperCase().includes("ALREADY_EXISTS");
}

export function createFirestoreInboxStore(db: FirebaseFirestore.Firestore): InboxStore {
    return {
        async createInboxDoc(wamid, data) {
            // Firestore docRef.create() is atomic and fails with ALREADY_EXISTS if wamid was already stored.
            await db.collection(WHATSAPP_INBOX_COLLECTION).doc(wamid).create(data);
        },
        async addAuditLog(entry) {
            await db.collection(WHATSAPP_OPS_LOGS_COLLECTION).add({
                ...entry,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
            });
        },
    };
}

export async function logWhatsappOpsEvent(
    store: Pick<InboxStore, "addAuditLog">,
    event: WhatsappOpsEventType,
    details: Record<string, unknown> = {}
): Promise<void> {
    try {
        await store.addAuditLog({ event, ...details });
    } catch (err) {
        console.warn("[WhatsApp Ops] Failed to write audit log:", err);
    }
}

export interface EnqueueResult {
    enqueued: boolean;
    duplicate: boolean;
    wamid: string;
}

/**
 * Atomically persists an inbound WhatsApp message keyed by its Meta `wamid`.
 * Duplicate webhook retries from Meta return `{ enqueued: false, duplicate: true }` without throwing.
 */
export async function enqueueInboundMessage(
    store: InboxStore,
    message: ParsedInboundMessage,
    receivedAtValue: FirebaseFirestore.FieldValue | FirebaseFirestore.Timestamp = admin.firestore.FieldValue.serverTimestamp()
): Promise<EnqueueResult> {
    const docData: WhatsappInboxDocument = {
        wamid: message.wamid,
        from: message.from,
        contactName: message.contactName,
        phoneNumberId: message.phoneNumberId,
        displayPhoneNumber: message.displayPhoneNumber,
        type: message.type,
        text: message.text,
        interactiveReplyId: message.interactiveReplyId,
        interactiveReplyTitle: message.interactiveReplyTitle,
        mediaId: message.mediaId,
        mediaMimeType: message.mediaMimeType,
        timestampEpochSec: message.timestampEpochSec,
        status: "QUEUED",
        phase: "PHASE_1_CONNECTIVITY",
        receivedAt: receivedAtValue,
    };

    try {
        await store.createInboxDoc(message.wamid, docData);
        await logWhatsappOpsEvent(store, "MESSAGE_QUEUED", {
            wamid: message.wamid,
            from: message.from,
            type: message.type,
        });
        return { enqueued: true, duplicate: false, wamid: message.wamid };
    } catch (err) {
        if (isAlreadyExistsError(err)) {
            await logWhatsappOpsEvent(store, "DUPLICATE_IGNORED", {
                wamid: message.wamid,
                from: message.from,
            });
            return { enqueued: false, duplicate: true, wamid: message.wamid };
        }
        throw err;
    }
}
