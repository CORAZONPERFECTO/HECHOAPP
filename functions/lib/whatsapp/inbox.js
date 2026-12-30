"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WHATSAPP_OPS_LOGS_COLLECTION = exports.WHATSAPP_INBOX_COLLECTION = void 0;
exports.isAlreadyExistsError = isAlreadyExistsError;
exports.createFirestoreInboxStore = createFirestoreInboxStore;
exports.logWhatsappOpsEvent = logWhatsappOpsEvent;
exports.enqueueInboundMessage = enqueueInboundMessage;
const admin = require("firebase-admin");
exports.WHATSAPP_INBOX_COLLECTION = "whatsapp_inbox";
exports.WHATSAPP_OPS_LOGS_COLLECTION = "whatsapp_ops_logs";
function isAlreadyExistsError(err) {
    if (!err || typeof err !== "object")
        return false;
    const e = err;
    if (e.code === 6 || e.code === "already-exists" || e.code === "ALREADY_EXISTS") {
        return true;
    }
    return typeof e.message === "string" && e.message.toUpperCase().includes("ALREADY_EXISTS");
}
function createFirestoreInboxStore(db) {
    return {
        async createInboxDoc(wamid, data) {
            // Firestore docRef.create() is atomic and fails with ALREADY_EXISTS if wamid was already stored.
            await db.collection(exports.WHATSAPP_INBOX_COLLECTION).doc(wamid).create(data);
        },
        async addAuditLog(entry) {
            await db.collection(exports.WHATSAPP_OPS_LOGS_COLLECTION).add({
                ...entry,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
            });
        },
    };
}
async function logWhatsappOpsEvent(store, event, details = {}) {
    try {
        await store.addAuditLog({ event, ...details });
    }
    catch (err) {
        console.warn("[WhatsApp Ops] Failed to write audit log:", err);
    }
}
/**
 * Atomically persists an inbound WhatsApp message keyed by its Meta `wamid`.
 * Duplicate webhook retries from Meta return `{ enqueued: false, duplicate: true }` without throwing.
 */
async function enqueueInboundMessage(store, message, receivedAtValue = admin.firestore.FieldValue.serverTimestamp()) {
    const docData = {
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
    }
    catch (err) {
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
//# sourceMappingURL=inbox.js.map