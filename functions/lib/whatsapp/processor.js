"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onWhatsappInboxCreated = void 0;
const firestore_1 = require("firebase-functions/v2/firestore");
const params_1 = require("firebase-functions/params");
const admin = require("firebase-admin");
const ai_orchestrator_1 = require("./ai-orchestrator");
const context_service_1 = require("./context-service");
const conversation_engine_1 = require("./conversation-engine");
const cost_guard_1 = require("./cost-guard");
const directory_1 = require("./directory");
const inbox_1 = require("./inbox");
const meta_client_1 = require("./meta-client");
const replies_1 = require("./replies");
const session_store_1 = require("./session-store");
const supervisor_notifier_1 = require("./supervisor-notifier");
const ticket_writer_1 = require("./ticket-writer");
const whatsappAccessToken = (0, params_1.defineSecret)("WHATSAPP_ACCESS_TOKEN");
const whatsappPhoneNumberId = (0, params_1.defineSecret)("WHATSAPP_PHONE_NUMBER_ID");
const geminiApiKey = (0, params_1.defineSecret)("GEMINI_API_KEY");
const whatsappOpsEnabled = (0, params_1.defineString)("WHATSAPP_OPS_ENABLED", { default: "true" });
const whatsappSilentIgnoreUnauthorized = (0, params_1.defineString)("WHATSAPP_SILENT_IGNORE_UNAUTHORIZED", {
    default: "true",
});
async function dispatchOutboundReply(config, to, reply) {
    if (reply.kind === "list") {
        return (0, meta_client_1.sendWhatsappList)(config, to, {
            headerText: reply.header,
            bodyText: reply.body,
            footerText: reply.footer,
            buttonText: reply.buttonText,
            sections: reply.sections,
        });
    }
    if (reply.kind === "buttons") {
        return (0, meta_client_1.sendWhatsappButtons)(config, to, reply.body, reply.buttons, reply.footer);
    }
    return (0, meta_client_1.sendWhatsappText)(config, to, reply.body);
}
/**
 * Asynchronous processor triggered whenever a unique message enters `whatsapp_inbox/{wamid}`.
 *
 * Phase 4 Flow:
 * 1. Check emergency kill switch `WHATSAPP_OPS_ENABLED`.
 * 2. Identify & authorize collaborator by E.164 phone (`whatsapp_phone_index` + fallback).
 * 3. Silently ignore unknown/inactive/non-staff phones by default (configurable via
 *    `WHATSAPP_SILENT_IGNORE_UNAUTHORIZED`) so clients are never bothered and no internal data leaks.
 * 4. Run conversational engine (Phase 2 RBAC context, Phase 3 Gemini extraction + multi-ticket
 *    sessions + budget guard, Phase 4 atomic commit into `tickets`/`ticketEvents`/`auditLogs`
 *    + real-time supervisor In-App notifications).
 */
exports.onWhatsappInboxCreated = (0, firestore_1.onDocumentCreated)({
    document: `${inbox_1.WHATSAPP_INBOX_COLLECTION}/{wamid}`,
    secrets: [whatsappAccessToken, whatsappPhoneNumberId, geminiApiKey],
    timeoutSeconds: 60,
    memory: "256MiB",
}, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const wamid = event.params.wamid;
    const data = snap.data();
    const db = admin.firestore();
    const inboxStore = (0, inbox_1.createFirestoreInboxStore)(db);
    // Emergency kill switch
    const enabledRaw = (whatsappOpsEnabled.value() || process.env.WHATSAPP_OPS_ENABLED || "true").toLowerCase();
    if (enabledRaw === "false" || enabledRaw === "0") {
        await snap.ref.update({
            status: "IGNORED",
            processedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "PROCESSING_DISABLED", { wamid, from: data.from });
        return;
    }
    const startedAtMs = Date.now();
    await snap.ref.update({
        status: "PROCESSING",
        phase: "PHASE_4_REGISTRATION",
    });
    try {
        const metaConfig = {
            accessToken: whatsappAccessToken.value() || process.env.WHATSAPP_ACCESS_TOKEN || "",
            phoneNumberId: data.phoneNumberId ||
                whatsappPhoneNumberId.value() ||
                process.env.WHATSAPP_PHONE_NUMBER_ID ||
                "",
        };
        // 1. Identify and authorize collaborator by phone number
        const directoryStore = (0, directory_1.createFirestoreDirectoryStore)(db);
        const resolution = await (0, directory_1.resolveCollaboratorByPhone)(directoryStore, data.from);
        if (!resolution.authorized || !resolution.collaborator) {
            const silentRaw = (whatsappSilentIgnoreUnauthorized.value() ||
                process.env.WHATSAPP_SILENT_IGNORE_UNAUTHORIZED ||
                "true").toLowerCase();
            const shouldIgnoreSilently = silentRaw !== "false" && silentRaw !== "0";
            let replyMessageId = null;
            if (!shouldIgnoreSilently) {
                const rejectReply = (0, replies_1.buildUnauthorizedReply)();
                const sendResult = await dispatchOutboundReply(metaConfig, data.from, rejectReply);
                replyMessageId = sendResult.messageId || null;
            }
            await snap.ref.update({
                status: shouldIgnoreSilently ? "IGNORED" : "PROCESSED",
                collaboratorUid: null,
                collaboratorRole: null,
                replyMetaMessageId: replyMessageId,
                processedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "UNAUTHORIZED_PHONE", {
                wamid,
                from: data.from,
                reason: resolution.reason || "NOT_FOUND",
                silentlyIgnored: shouldIgnoreSilently,
                latencyMs: Date.now() - startedAtMs,
            });
            return;
        }
        const collaborator = resolution.collaborator;
        await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "COLLABORATOR_IDENTIFIED", {
            wamid,
            uid: collaborator.uid,
            role: collaborator.role,
            source: resolution.source,
        });
        // 2. Run Phase 4 conversational orchestration + transactional registration
        const resolvedGeminiKey = geminiApiKey.value() || process.env.GEMINI_API_KEY || "";
        const turnResult = await (0, conversation_engine_1.processCollaboratorTurn)({
            contextStore: (0, context_service_1.createFirestoreContextStore)(db),
            sessionStore: (0, session_store_1.createFirestoreSessionStore)(db),
            costStore: (0, cost_guard_1.createFirestoreCostStore)(db),
            aiRunner: (0, ai_orchestrator_1.createGeminiModelRunner)(resolvedGeminiKey),
            ticketWriterStore: (0, ticket_writer_1.createFirestoreTicketWriterStore)(db),
            supervisorNotifierStore: (0, supervisor_notifier_1.createFirestoreSupervisorNotifierStore)(db),
            logEvent: (evt, details) => (0, inbox_1.logWhatsappOpsEvent)(inboxStore, evt, details),
        }, collaborator, data, wamid);
        // 3. Send interactive WhatsApp reply
        const sendResult = await dispatchOutboundReply(metaConfig, data.from, turnResult.reply);
        if (!sendResult.ok) {
            throw new Error(sendResult.error || "Meta Cloud API send failed");
        }
        await snap.ref.update({
            status: "PROCESSED",
            collaboratorUid: collaborator.uid,
            collaboratorRole: collaborator.role,
            replyMetaMessageId: sendResult.messageId || null,
            processedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "MESSAGE_PROCESSED", {
            wamid,
            uid: collaborator.uid,
            role: collaborator.role,
            intent: turnResult.intentType,
            replyKind: turnResult.reply.kind,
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
        await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "PROCESSING_FAILED", {
            stage: "processor",
            wamid,
            from: data.from,
            error: errorMessage,
            latencyMs: Date.now() - startedAtMs,
        });
    }
});
//# sourceMappingURL=processor.js.map