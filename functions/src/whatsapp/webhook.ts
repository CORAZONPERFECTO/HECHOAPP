import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import * as admin from "firebase-admin";
import {
    parseMetaWebhookPayload,
    safeTokenEquals,
    verifyMetaSignature,
} from "./security";
import {
    createFirestoreInboxStore,
    enqueueInboundMessage,
    logWhatsappOpsEvent,
} from "./inbox";

const whatsappVerifyToken = defineSecret("WHATSAPP_VERIFY_TOKEN");
const whatsappAppSecret = defineSecret("WHATSAPP_APP_SECRET");

/**
 * Meta WhatsApp Business Platform Webhook (Phase 1 — Secure & Idempotent).
 *
 * - GET: Completes Meta's webhook verification handshake (`hub.challenge`).
 * - POST: Verifies `X-Hub-Signature-256` against `req.rawBody`, atomically enqueues
 *   each inbound message by `wamid` into `whatsapp_inbox/{wamid}`, and returns HTTP 200
 *   immediately so Meta never times out or triggers duplicate retries.
 */
export const whatsappOpsWebhook = onRequest(
    {
        secrets: [whatsappVerifyToken, whatsappAppSecret],
        timeoutSeconds: 15,
        memory: "256MiB",
    },
    async (req, res) => {
        const store = createFirestoreInboxStore(admin.firestore());

        // 1. Meta Webhook Verification (GET)
        if (req.method === "GET") {
            const mode = typeof req.query["hub.mode"] === "string" ? req.query["hub.mode"] : "";
            const token = typeof req.query["hub.verify_token"] === "string" ? req.query["hub.verify_token"] : "";
            const challenge = typeof req.query["hub.challenge"] === "string" ? req.query["hub.challenge"] : "";

            const expectedToken = whatsappVerifyToken.value() || process.env.WHATSAPP_VERIFY_TOKEN || "";

            if (mode === "subscribe" && challenge && safeTokenEquals(token, expectedToken)) {
                await logWhatsappOpsEvent(store, "WEBHOOK_VERIFIED", { mode });
                res.status(200).send(challenge);
                return;
            }

            await logWhatsappOpsEvent(store, "WEBHOOK_VERIFY_FAILED", { mode });
            res.sendStatus(403);
            return;
        }

        // 2. Meta Event Delivery (POST)
        if (req.method === "POST") {
            const signatureHeader = req.header("x-hub-signature-256");
            const appSecret = whatsappAppSecret.value() || process.env.WHATSAPP_APP_SECRET || "";

            const isValid = verifyMetaSignature(req.rawBody, signatureHeader, appSecret);
            if (!isValid) {
                await logWhatsappOpsEvent(store, "SIGNATURE_INVALID", {
                    hasSignature: Boolean(signatureHeader),
                    ip: req.ip || null,
                });
                res.status(401).json({ error: "Invalid webhook signature" });
                return;
            }

            try {
                const messages = parseMetaWebhookPayload(req.body);
                for (const msg of messages) {
                    await enqueueInboundMessage(store, msg);
                }

                // Always reply 200 quickly to Meta once events are safely durably queued.
                res.status(200).json({ received: true, messagesCount: messages.length });
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : "Unknown webhook error";
                console.error("[whatsappOpsWebhook] Processing error:", error);
                await logWhatsappOpsEvent(store, "PROCESSING_FAILED", { stage: "webhook", error: message });
                res.status(500).json({ error: "Failed to enqueue webhook payload" });
            }
            return;
        }

        res.sendStatus(405);
    }
);
