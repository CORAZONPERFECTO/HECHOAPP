"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onWhatsappInboxCreated = void 0;
const firestore_1 = require("firebase-functions/v2/firestore");
const params_1 = require("firebase-functions/params");
const admin = require("firebase-admin");
const meta_client_1 = require("./meta-client");
const inbox_1 = require("./inbox");
const directory_1 = require("./directory");
const context_service_1 = require("./context-service");
const replies_1 = require("./replies");
const whatsappAccessToken = (0, params_1.defineSecret)("WHATSAPP_ACCESS_TOKEN");
const whatsappPhoneNumberId = (0, params_1.defineSecret)("WHATSAPP_PHONE_NUMBER_ID");
const whatsappOpsEnabled = (0, params_1.defineString)("WHATSAPP_OPS_ENABLED", { default: "true" });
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
 * Phase 2 Flow:
 * 1. Check kill switch `WHATSAPP_OPS_ENABLED`.
 * 2. Identify & authorize collaborator by E.164 phone (`whatsapp_phone_index` + fallback).
 * 3. Reject unknown/inactive/non-staff phones safely without leaking any company data.
 * 4. Query authorized tickets/projects (with villa/client search) and respond via Interactive Lists/Buttons.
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
        phase: "PHASE_2_IDENTITY_CONTEXT",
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
            const rejectReply = (0, replies_1.buildUnauthorizedReply)();
            const sendResult = await dispatchOutboundReply(metaConfig, data.from, rejectReply);
            await snap.ref.update({
                status: "PROCESSED",
                collaboratorUid: null,
                collaboratorRole: null,
                replyMetaMessageId: sendResult.messageId || null,
                processedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "UNAUTHORIZED_PHONE", {
                wamid,
                from: data.from,
                reason: resolution.reason || "NOT_FOUND",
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
        // 2. Resolve Phase 2 intent & authorized operational context
        const contextStore = (0, context_service_1.createFirestoreContextStore)(db);
        const intent = (0, replies_1.parsePhase2Intent)(data);
        let reply;
        if (intent.type === "HELP") {
            reply = (0, replies_1.buildHelpReply)(collaborator);
        }
        else if (intent.type === "LIST_PROJECTS") {
            const projects = await (0, context_service_1.getAuthorizedProjects)(contextStore, collaborator);
            reply = (0, replies_1.buildProjectListReply)(collaborator, projects);
            await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "CONTEXT_VIEWED", {
                wamid,
                uid: collaborator.uid,
                view: "PROJECTS",
                count: projects.length,
            });
        }
        else if (intent.type === "SELECT_TICKET") {
            const detail = await (0, context_service_1.getAuthorizedTicketDetail)(contextStore, collaborator, intent.ticketId);
            if (!detail.allowed) {
                await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "ACCESS_DENIED", {
                    wamid,
                    uid: collaborator.uid,
                    ticketId: intent.ticketId,
                });
                reply = {
                    kind: "buttons",
                    body: "🔒 No tienes permisos para consultar esa orden.",
                    buttons: [{ id: "menu_tickets", title: "Ver mis órdenes" }],
                    footer: "HECHO App • Seguridad",
                };
            }
            else if (!detail.ticket) {
                reply = {
                    kind: "buttons",
                    body: "⚠️ No encontré esa orden. Puede haber sido cerrada o eliminada.",
                    buttons: [{ id: "menu_tickets", title: "Ver órdenes" }],
                    footer: "HECHO App",
                };
            }
            else {
                reply = (0, replies_1.buildTicketDetailReply)(collaborator, detail.ticket);
                await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "CONTEXT_VIEWED", {
                    wamid,
                    uid: collaborator.uid,
                    view: "TICKET_DETAIL",
                    ticketId: detail.ticket.id,
                    ticketNumber: detail.ticket.ticketNumber,
                });
            }
        }
        else if (intent.type === "SEARCH_TICKETS") {
            const tickets = await (0, context_service_1.getAuthorizedTickets)(contextStore, collaborator, intent.query);
            reply = (0, replies_1.buildTicketListReply)(collaborator, tickets, intent.query);
            await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "CONTEXT_VIEWED", {
                wamid,
                uid: collaborator.uid,
                view: "SEARCH_TICKETS",
                query: intent.query,
                count: tickets.length,
            });
        }
        else {
            const tickets = await (0, context_service_1.getAuthorizedTickets)(contextStore, collaborator);
            reply = (0, replies_1.buildTicketListReply)(collaborator, tickets);
            await (0, inbox_1.logWhatsappOpsEvent)(inboxStore, "CONTEXT_VIEWED", {
                wamid,
                uid: collaborator.uid,
                view: "LIST_TICKETS",
                count: tickets.length,
            });
        }
        // 3. Send interactive WhatsApp reply
        const sendResult = await dispatchOutboundReply(metaConfig, data.from, reply);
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
            intent: intent.type,
            replyKind: reply.kind,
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