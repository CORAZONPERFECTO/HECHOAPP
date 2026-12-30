"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onWhatsappInboxCreated = void 0;
const firestore_1 = require("firebase-functions/v2/firestore");
const params_1 = require("firebase-functions/params");
const admin = require("firebase-admin");
const meta_client_1 = require("./meta-client");
const inbox_1 = require("./inbox");
const replies_1 = require("./replies");
const whatsappAccessToken = (0, params_1.defineSecret)("WHATSAPP_ACCESS_TOKEN");
const whatsappPhoneNumberId = (0, params_1.defineSecret)("WHATSAPP_PHONE_NUMBER_ID");
const whatsappOpsEnabled = (0, params_1.defineString)("WHATSAPP_OPS_ENABLED", { default: "true" });
/**
 * Asynchronous processor triggered whenever a unique message enters `whatsapp_inbox/{wamid}`.
 */
exports.onWhatsappInboxCreated = (0, firestore_1.onDocumentCreated)({
    document: `${inbox_1.WHATSAPP_INBOX_COLLECTION}/{wamid}`,
    secrets: [whatsappAccessToken, whatsappPhoneNumberId],
    timeoutSeconds: 30,
    memory: "256MiB",
}, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const wamid = event.params.wamid;
    const data = snap.data();
    const db = admin.firestore();
    const store = (0, inbox_1.createFirestoreInboxStore)(db);
    // Emergency kill switch
    const enabledRaw = (whatsappOpsEnabled.value() || process.env.WHATSAPP_OPS_ENABLED || "true").toLowerCase();
    if (enabledRaw === "false" || enabledRaw === "0") {
        await snap.ref.update({
            status: "IGNORED",
            processedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        await (0, inbox_1.logWhatsappOpsEvent)(store, "PROCESSING_DISABLED", { wamid, from: data.from });
        return;
    }
    const startedAtMs = Date.now();
    await snap.ref.update({ status: "PROCESSING" });
    try {
        const config = {
            accessToken: whatsappAccessToken.value() || process.env.WHATSAPP_ACCESS_TOKEN || "",
            phoneNumberId: data.phoneNumberId ||
                whatsappPhoneNumberId.value() ||
                process.env.WHATSAPP_PHONE_NUMBER_ID ||
                "",
        };
        const reply = (0, replies_1.buildPhase1Reply)(data);
        const sendResult = reply.buttons.length > 0
            ? await (0, meta_client_1.sendWhatsappButtons)(config, data.from, reply.body, reply.buttons, "HECHO SRL • Fase 1")
            : await (0, meta_client_1.sendWhatsappText)(config, data.from, reply.body);
        if (!sendResult.ok) {
            throw new Error(sendResult.error || "Meta Cloud API send failed");
        }
        await snap.ref.update({
            status: "PROCESSED",
            replyMetaMessageId: sendResult.messageId || null,
            processedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        await (0, inbox_1.logWhatsappOpsEvent)(store, "MESSAGE_PROCESSED", {
            wamid,
            from: data.from,
            type: data.type,
            replyMetaMessageId: sendResult.messageId || null,
            latencyMs: Date.now() - startedAtMs,
        });
    }
    catch (error) {
        const errorMessage = error instanceof Error ? error.message : "Unknown processing error";
        console.error(`[onWhatsappInboxCreated] Error processing ${wamid}:`, error);
        await snap.ref.update({
            status: "FAILED",
            errorMessage,
            processedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        await (0, inbox_1.logWhatsappOpsEvent)(store, "PROCESSING_FAILED", {
            stage: "processor",
            wamid,
            from: data.from,
            error: errorMessage,
            latencyMs: Date.now() - startedAtMs,
        });
    }
});
//# sourceMappingURL=processor.js.map