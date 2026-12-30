import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineSecret, defineString } from "firebase-functions/params";
import * as admin from "firebase-admin";
import { sendWhatsappButtons, sendWhatsappText } from "./meta-client";
import {
    createFirestoreInboxStore,
    logWhatsappOpsEvent,
    WHATSAPP_INBOX_COLLECTION,
} from "./inbox";
import { WhatsappInboxDocument } from "./types";
import { buildPhase1Reply } from "./replies";

const whatsappAccessToken = defineSecret("WHATSAPP_ACCESS_TOKEN");
const whatsappPhoneNumberId = defineSecret("WHATSAPP_PHONE_NUMBER_ID");
const whatsappOpsEnabled = defineString("WHATSAPP_OPS_ENABLED", { default: "true" });

/**
 * Asynchronous processor triggered whenever a unique message enters `whatsapp_inbox/{wamid}`.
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
        const store = createFirestoreInboxStore(db);

        // Emergency kill switch
        const enabledRaw = (whatsappOpsEnabled.value() || process.env.WHATSAPP_OPS_ENABLED || "true").toLowerCase();
        if (enabledRaw === "false" || enabledRaw === "0") {
            await snap.ref.update({
                status: "IGNORED",
                processedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            await logWhatsappOpsEvent(store, "PROCESSING_DISABLED", { wamid, from: data.from });
            return;
        }

        const startedAtMs = Date.now();
        await snap.ref.update({ status: "PROCESSING" });

        try {
            const config = {
                accessToken: whatsappAccessToken.value() || process.env.WHATSAPP_ACCESS_TOKEN || "",
                phoneNumberId:
                    data.phoneNumberId ||
                    whatsappPhoneNumberId.value() ||
                    process.env.WHATSAPP_PHONE_NUMBER_ID ||
                    "",
            };

            const reply = buildPhase1Reply(data);
            const sendResult =
                reply.buttons.length > 0
                    ? await sendWhatsappButtons(config, data.from, reply.body, reply.buttons, "HECHO SRL • Fase 1")
                    : await sendWhatsappText(config, data.from, reply.body);

            if (!sendResult.ok) {
                throw new Error(sendResult.error || "Meta Cloud API send failed");
            }

            await snap.ref.update({
                status: "PROCESSED",
                replyMetaMessageId: sendResult.messageId || null,
                processedAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            await logWhatsappOpsEvent(store, "MESSAGE_PROCESSED", {
                wamid,
                from: data.from,
                type: data.type,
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

            await logWhatsappOpsEvent(store, "PROCESSING_FAILED", {
                stage: "processor",
                wamid,
                from: data.from,
                error: errorMessage,
                latencyMs: Date.now() - startedAtMs,
            });
        }
    }
);
