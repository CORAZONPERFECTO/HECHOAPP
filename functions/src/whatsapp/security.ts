import * as crypto from "crypto";
import { InboundMessageKind, ParsedInboundMessage } from "./types";

/**
 * Constant-time string equality check using SHA-256 digests so lengths never leak.
 */
export function safeTokenEquals(provided: string, expected: string): boolean {
    if (!provided || !expected) return false;
    const hashA = crypto.createHash("sha256").update(provided, "utf8").digest();
    const hashB = crypto.createHash("sha256").update(expected, "utf8").digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Verifies Meta's `X-Hub-Signature-256` header (`sha256=<hex>`) against the exact raw request bytes.
 * Never compute HMAC over `JSON.stringify(req.body)` because formatting differences invalidate the signature.
 */
export function verifyMetaSignature(
    rawBody: Buffer | string | undefined,
    signatureHeader: string | undefined,
    appSecret: string | undefined
): boolean {
    if (!rawBody || !signatureHeader || !appSecret) return false;
    if (!signatureHeader.startsWith("sha256=")) return false;

    const providedHex = signatureHeader.slice("sha256=".length).trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(providedHex)) return false;

    const bodyBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
    const expectedHex = crypto
        .createHmac("sha256", appSecret)
        .update(bodyBuffer)
        .digest("hex");

    const providedBuf = Buffer.from(providedHex, "hex");
    const expectedBuf = Buffer.from(expectedHex, "hex");

    if (providedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Normalizes a Dominican Republic or international phone number to E.164 digits without '+'
 * (e.g. "809-555-1234" -> "18095551234", "+1 (829) 555-0000" -> "18295550000").
 * Returns null if the phone number is too short or invalid.
 */
export function normalizePhoneE164(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const digits = String(raw).replace(/[^\d]/g, "");
    if (!digits) return null;

    // 10-digit Dominican Republic local numbers (809 / 829 / 849) -> prepend NANP country code '1'
    if (digits.length === 10 && /^(809|829|849)/.test(digits)) {
        return `1${digits}`;
    }

    // Standard E.164 numbers have 10 to 15 digits
    if (digits.length >= 10 && digits.length <= 15) {
        return digits;
    }

    return null;
}

const KNOWN_TYPES = new Set<InboundMessageKind>([
    "text",
    "interactive",
    "audio",
    "image",
    "document",
    "video",
    "location",
]);

/**
 * Extracts inbound user messages from a Meta WhatsApp Business webhook JSON payload.
 * Cleanly ignores delivery/read status updates (`value.statuses`) and non-WhatsApp objects.
 */
export function parseMetaWebhookPayload(payload: unknown): ParsedInboundMessage[] {
    if (!payload || typeof payload !== "object") return [];
    const root = payload as Record<string, unknown>;
    if (root.object !== "whatsapp_business_account") return [];
    if (!Array.isArray(root.entry)) return [];

    const results: ParsedInboundMessage[] = [];

    for (const entry of root.entry) {
        const changes = (entry as Record<string, unknown>)?.changes;
        if (!Array.isArray(changes)) continue;

        for (const change of changes) {
            const value = (change as Record<string, unknown>)?.value as Record<string, unknown> | undefined;
            if (!value || !Array.isArray(value.messages)) continue;

            const metadata = (value.metadata || {}) as Record<string, unknown>;
            const phoneNumberId = String(metadata.phone_number_id || "");
            const displayPhoneNumber = metadata.display_phone_number
                ? String(metadata.display_phone_number)
                : null;

            // Map wa_id -> profile name for convenience
            const contactNames = new Map<string, string>();
            if (Array.isArray(value.contacts)) {
                for (const c of value.contacts) {
                    const contact = c as Record<string, unknown>;
                    const waId = typeof contact.wa_id === "string" ? contact.wa_id : "";
                    const profile = contact.profile as Record<string, unknown> | undefined;
                    if (waId && typeof profile?.name === "string") {
                        contactNames.set(waId, profile.name);
                    }
                }
            }

            for (const rawMsg of value.messages) {
                const msg = rawMsg as Record<string, unknown>;
                const wamid = typeof msg.id === "string" ? msg.id.trim() : "";
                const rawFrom = typeof msg.from === "string" ? msg.from.trim() : "";
                const from = normalizePhoneE164(rawFrom) || rawFrom;

                if (!wamid || !from) continue;

                const rawType = typeof msg.type === "string" ? msg.type : "unknown";
                const type: InboundMessageKind = KNOWN_TYPES.has(rawType as InboundMessageKind)
                    ? (rawType as InboundMessageKind)
                    : "unknown";

                let text = "";
                let interactiveReplyId: string | null = null;
                let interactiveReplyTitle: string | null = null;
                let mediaId: string | null = null;
                let mediaMimeType: string | null = null;

                if (type === "text") {
                    const textObj = msg.text as Record<string, unknown> | undefined;
                    text = typeof textObj?.body === "string" ? textObj.body.trim() : "";
                } else if (type === "interactive") {
                    const interactive = msg.interactive as Record<string, unknown> | undefined;
                    const buttonReply = interactive?.button_reply as Record<string, unknown> | undefined;
                    const listReply = interactive?.list_reply as Record<string, unknown> | undefined;
                    const reply = buttonReply || listReply;
                    if (reply) {
                        interactiveReplyId = typeof reply.id === "string" ? reply.id : null;
                        interactiveReplyTitle = typeof reply.title === "string" ? reply.title : null;
                        text = interactiveReplyTitle || interactiveReplyId || "";
                    }
                } else if (type === "audio" || type === "image" || type === "document" || type === "video") {
                    const mediaObj = msg[type] as Record<string, unknown> | undefined;
                    mediaId = typeof mediaObj?.id === "string" ? mediaObj.id : null;
                    mediaMimeType = typeof mediaObj?.mime_type === "string" ? mediaObj.mime_type : null;
                    if (typeof mediaObj?.caption === "string") {
                        text = mediaObj.caption.trim();
                    }
                }

                const tsNum = msg.timestamp ? Number(msg.timestamp) : NaN;

                results.push({
                    wamid,
                    from,
                    contactName: contactNames.get(rawFrom) || contactNames.get(from) || null,
                    phoneNumberId,
                    displayPhoneNumber,
                    type,
                    text,
                    interactiveReplyId,
                    interactiveReplyTitle,
                    mediaId,
                    mediaMimeType,
                    timestampEpochSec: Number.isFinite(tsNum) ? tsNum : null,
                });
            }
        }
    }

    return results;
}
