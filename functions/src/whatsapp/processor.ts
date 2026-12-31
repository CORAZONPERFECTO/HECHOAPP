import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineSecret, defineString } from "firebase-functions/params";
import * as admin from "firebase-admin";
import { createGeminiModelRunner } from "./ai-orchestrator";
import { createFirestoreContextStore } from "./context-service";
import { processCollaboratorTurn } from "./conversation-engine";
import { createFirestoreCostStore } from "./cost-guard";
import { createFirestoreDirectoryStore, resolveCollaboratorByPhone } from "./directory";
import {
    createFirestoreInboxStore,
    logWhatsappOpsEvent,
    WHATSAPP_INBOX_COLLECTION,
} from "./inbox";
import {
    MetaClientConfig,
    sendWhatsappButtons,
    sendWhatsappList,
    sendWhatsappText,
} from "./meta-client";
import { buildUnauthorizedReply, OutboundReply } from "./replies";
import { createFirestoreSessionStore } from "./session-store";
import { createFirestoreSupervisorNotifierStore } from "./supervisor-notifier";
import { createFirestoreTicketWriterStore } from "./ticket-writer";
import { MetaSendResult, WhatsappInboxDocument } from "./types";

const whatsappAccessToken = defineSecret("WHATSAPP_ACCESS_TOKEN");
const whatsappPhoneNumberId = defineSecret("WHATSAPP_PHONE_NUMBER_ID");
const geminiApiKey = defineSecret("GEMINI_API_KEY");
const whatsappOpsEnabled = defineString("WHATSAPP_OPS_ENABLED", { default: "true" });
const whatsappSilentIgnoreUnauthorized = defineString("WHATSAPP_SILENT_IGNORE_UNAUTHORIZED", {
    default: "true",
});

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
 * Phase 4 Flow:
 * 1. Check emergency kill switch `WHATSAPP_OPS_ENABLED`.
 * 2. Identify & authorize collaborator by E.164 phone (`whatsapp_phone_index` + fallback).
 * 3. Silently ignore unknown/inactive/non-staff phones by default (configurable via
 *    `WHATSAPP_SILENT_IGNORE_UNAUTHORIZED`) so clients are never bothered and no internal data leaks.
 * 4. Run conversational engine (Phase 2 RBAC context, Phase 3 Gemini extraction + multi-ticket
 *    sessions + budget guard, Phase 4 atomic commit into `tickets`/`ticketEvents`/`auditLogs`
 *    + real-time supervisor In-App notifications).
 */
export const onWhatsappInboxCreated = onDocumentCreated(
    {
        document: `${WHATSAPP_INBOX_COLLECTION}/{wamid}`,
        secrets: [whatsappAccessToken, whatsappPhoneNumberId, geminiApiKey],
        timeoutSeconds: 60,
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
            phase: "PHASE_4_REGISTRATION",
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
                const silentRaw = (
                    whatsappSilentIgnoreUnauthorized.value() ||
                    process.env.WHATSAPP_SILENT_IGNORE_UNAUTHORIZED ||
                    "true"
                ).toLowerCase();
                const shouldIgnoreSilently = silentRaw !== "false" && silentRaw !== "0";

                let replyMessageId: string | null = null;
                if (!shouldIgnoreSilently) {
                    const rejectReply = buildUnauthorizedReply();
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

                await logWhatsappOpsEvent(inboxStore, "UNAUTHORIZED_PHONE", {
                    wamid,
                    from: data.from,
                    reason: resolution.reason || "NOT_FOUND",
                    silentlyIgnored: shouldIgnoreSilently,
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

            // 2. Run Phase 4 conversational orchestration + transactional registration
            const resolvedGeminiKey = geminiApiKey.value() || process.env.GEMINI_API_KEY || "";
            const turnResult = await processCollaboratorTurn(
                {
                    contextStore: createFirestoreContextStore(db),
                    sessionStore: createFirestoreSessionStore(db),
                    costStore: createFirestoreCostStore(db),
                    aiRunner: createGeminiModelRunner(resolvedGeminiKey),
                    ticketWriterStore: createFirestoreTicketWriterStore(db),
                    supervisorNotifierStore: createFirestoreSupervisorNotifierStore(db),
                    logEvent: (evt, details) => logWhatsappOpsEvent(inboxStore, evt, details),
                },
                collaborator,
                data,
                wamid
            );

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

            await logWhatsappOpsEvent(inboxStore, "MESSAGE_PROCESSED", {
                wamid,
                uid: collaborator.uid,
                role: collaborator.role,
                intent: turnResult.intentType,
                replyKind: turnResult.reply.kind,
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
