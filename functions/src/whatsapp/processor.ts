import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineSecret, defineString } from "firebase-functions/params";
import * as admin from "firebase-admin";
import {
    MetaClientConfig,
    sendWhatsappButtons,
    sendWhatsappList,
    sendWhatsappText,
} from "./meta-client";
import {
    createFirestoreInboxStore,
    logWhatsappOpsEvent,
    WHATSAPP_INBOX_COLLECTION,
} from "./inbox";
import {
    createFirestoreDirectoryStore,
    resolveCollaboratorByPhone,
} from "./directory";
import {
    createFirestoreContextStore,
    getAuthorizedProjects,
    getAuthorizedTicketDetail,
    getAuthorizedTickets,
} from "./context-service";
import {
    buildHelpReply,
    buildProjectListReply,
    buildTicketDetailReply,
    buildTicketListReply,
    buildUnauthorizedReply,
    OutboundReply,
    parsePhase2Intent,
} from "./replies";
import { MetaSendResult, WhatsappInboxDocument } from "./types";

const whatsappAccessToken = defineSecret("WHATSAPP_ACCESS_TOKEN");
const whatsappPhoneNumberId = defineSecret("WHATSAPP_PHONE_NUMBER_ID");
const whatsappOpsEnabled = defineString("WHATSAPP_OPS_ENABLED", { default: "true" });

async function dispatchOutboundReply(
    config: MetaClientConfig,
    to: string,
    reply: OutboundReply
): Promise<MetaSendResult> {
    if (reply.kind === "list") {
        return sendWhatsappList(config, to, {
            headerText: reply.header,
            bodyText: reply.body,
            footerText: reply.footer,
            buttonText: reply.buttonText,
            sections: reply.sections,
        });
    }
    if (reply.kind === "buttons") {
        return sendWhatsappButtons(config, to, reply.body, reply.buttons, reply.footer);
    }
    return sendWhatsappText(config, to, reply.body);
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
export const onWhatsappInboxCreated = onDocumentCreated(
    {
        document: `${WHATSAPP_INBOX_COLLECTION}/{wamid}`,
        secrets: [whatsappAccessToken, whatsappPhoneNumberId],
        timeoutSeconds: 30,
        memory: "256MiB",
    },
    async (event) => {
        const snap = event.data;
        if (!snap) return;

        const wamid = event.params.wamid;
        const data = snap.data() as WhatsappInboxDocument;
        const db = admin.firestore();
        const inboxStore = createFirestoreInboxStore(db);

        // Emergency kill switch
        const enabledRaw = (whatsappOpsEnabled.value() || process.env.WHATSAPP_OPS_ENABLED || "true").toLowerCase();
        if (enabledRaw === "false" || enabledRaw === "0") {
            await snap.ref.update({
                status: "IGNORED",
                processedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            await logWhatsappOpsEvent(inboxStore, "PROCESSING_DISABLED", { wamid, from: data.from });
            return;
        }

        const startedAtMs = Date.now();
        await snap.ref.update({
            status: "PROCESSING",
            phase: "PHASE_2_IDENTITY_CONTEXT",
        });

        try {
            const metaConfig: MetaClientConfig = {
                accessToken: whatsappAccessToken.value() || process.env.WHATSAPP_ACCESS_TOKEN || "",
                phoneNumberId:
                    data.phoneNumberId ||
                    whatsappPhoneNumberId.value() ||
                    process.env.WHATSAPP_PHONE_NUMBER_ID ||
                    "",
            };

            // 1. Identify and authorize collaborator by phone number
            const directoryStore = createFirestoreDirectoryStore(db);
            const resolution = await resolveCollaboratorByPhone(directoryStore, data.from);

            if (!resolution.authorized || !resolution.collaborator) {
                const rejectReply = buildUnauthorizedReply();
                const sendResult = await dispatchOutboundReply(metaConfig, data.from, rejectReply);

                await snap.ref.update({
                    status: "PROCESSED",
                    collaboratorUid: null,
                    collaboratorRole: null,
                    replyMetaMessageId: sendResult.messageId || null,
                    processedAt: admin.firestore.FieldValue.serverTimestamp(),
                });

                await logWhatsappOpsEvent(inboxStore, "UNAUTHORIZED_PHONE", {
                    wamid,
                    from: data.from,
                    reason: resolution.reason || "NOT_FOUND",
                    latencyMs: Date.now() - startedAtMs,
                });
                return;
            }

            const collaborator = resolution.collaborator;
            await logWhatsappOpsEvent(inboxStore, "COLLABORATOR_IDENTIFIED", {
                wamid,
                uid: collaborator.uid,
                role: collaborator.role,
                source: resolution.source,
            });

            // 2. Resolve Phase 2 intent & authorized operational context
            const contextStore = createFirestoreContextStore(db);
            const intent = parsePhase2Intent(data);
            let reply: OutboundReply;

            if (intent.type === "HELP") {
                reply = buildHelpReply(collaborator);
            } else if (intent.type === "LIST_PROJECTS") {
                const projects = await getAuthorizedProjects(contextStore, collaborator);
                reply = buildProjectListReply(collaborator, projects);
                await logWhatsappOpsEvent(inboxStore, "CONTEXT_VIEWED", {
                    wamid,
                    uid: collaborator.uid,
                    view: "PROJECTS",
                    count: projects.length,
                });
            } else if (intent.type === "SELECT_TICKET") {
                const detail = await getAuthorizedTicketDetail(contextStore, collaborator, intent.ticketId);
                if (!detail.allowed) {
                    await logWhatsappOpsEvent(inboxStore, "ACCESS_DENIED", {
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
                } else if (!detail.ticket) {
                    reply = {
                        kind: "buttons",
                        body: "⚠️ No encontré esa orden. Puede haber sido cerrada o eliminada.",
                        buttons: [{ id: "menu_tickets", title: "Ver órdenes" }],
                        footer: "HECHO App",
                    };
                } else {
                    reply = buildTicketDetailReply(collaborator, detail.ticket);
                    await logWhatsappOpsEvent(inboxStore, "CONTEXT_VIEWED", {
                        wamid,
                        uid: collaborator.uid,
                        view: "TICKET_DETAIL",
                        ticketId: detail.ticket.id,
                        ticketNumber: detail.ticket.ticketNumber,
                    });
                }
            } else if (intent.type === "SEARCH_TICKETS") {
                const tickets = await getAuthorizedTickets(contextStore, collaborator, intent.query);
                reply = buildTicketListReply(collaborator, tickets, intent.query);
                await logWhatsappOpsEvent(inboxStore, "CONTEXT_VIEWED", {
                    wamid,
                    uid: collaborator.uid,
                    view: "SEARCH_TICKETS",
                    query: intent.query,
                    count: tickets.length,
                });
            } else {
                const tickets = await getAuthorizedTickets(contextStore, collaborator);
                reply = buildTicketListReply(collaborator, tickets);
                await logWhatsappOpsEvent(inboxStore, "CONTEXT_VIEWED", {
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

            await logWhatsappOpsEvent(inboxStore, "MESSAGE_PROCESSED", {
                wamid,
                uid: collaborator.uid,
                role: collaborator.role,
                intent: intent.type,
                replyKind: reply.kind,
                replyMetaMessageId: sendResult.messageId || null,
                latencyMs: Date.now() - startedAtMs,
            });
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : "Unknown processing error";
            console.error(`[onWhatsappInboxCreated] Error processing ${wamid}:`, error);

            await snap.ref.update({
                status: "FAILED",
                errorMessage,
                processedAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            await logWhatsappOpsEvent(inboxStore, "PROCESSING_FAILED", {
                stage: "processor",
                wamid,
                from: data.from,
                error: errorMessage,
                latencyMs: Date.now() - startedAtMs,
            });
        }
    }
);
