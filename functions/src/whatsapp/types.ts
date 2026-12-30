/**
 * Types for HECHOAPP WhatsApp Business Platform (Meta Cloud API v22.0) — Phase 1 Connectivity.
 */

export type WhatsappInboxStatus = "QUEUED" | "PROCESSING" | "PROCESSED" | "IGNORED" | "FAILED";

export type InboundMessageKind =
    | "text"
    | "interactive"
    | "audio"
    | "image"
    | "document"
    | "video"
    | "location"
    | "unknown";

export interface ParsedInboundMessage {
    wamid: string;
    from: string; // E.164 digits without '+' (as sent by Meta, e.g. "18095551234")
    contactName: string | null;
    phoneNumberId: string;
    displayPhoneNumber: string | null;
    type: InboundMessageKind;
    text: string;
    interactiveReplyId: string | null;
    interactiveReplyTitle: string | null;
    mediaId: string | null;
    mediaMimeType: string | null;
    timestampEpochSec: number | null;
}

export interface WhatsappInboxDocument {
    wamid: string;
    from: string;
    contactName: string | null;
    phoneNumberId: string;
    displayPhoneNumber: string | null;
    type: InboundMessageKind;
    text: string;
    interactiveReplyId: string | null;
    interactiveReplyTitle: string | null;
    mediaId: string | null;
    mediaMimeType: string | null;
    timestampEpochSec: number | null;
    status: WhatsappInboxStatus;
    phase: "PHASE_1_CONNECTIVITY";
    receivedAt: FirebaseFirestore.FieldValue | FirebaseFirestore.Timestamp;
    processedAt?: FirebaseFirestore.FieldValue | FirebaseFirestore.Timestamp;
    replyMetaMessageId?: string | null;
    errorMessage?: string | null;
}

export type WhatsappOpsEventType =
    | "WEBHOOK_VERIFIED"
    | "WEBHOOK_VERIFY_FAILED"
    | "SIGNATURE_INVALID"
    | "MESSAGE_QUEUED"
    | "DUPLICATE_IGNORED"
    | "MESSAGE_PROCESSED"
    | "PROCESSING_DISABLED"
    | "PROCESSING_FAILED";

export interface WhatsappReplyButton {
    id: string;
    title: string; // Meta Cloud API limit: max 20 chars
}

export interface MetaSendResult {
    ok: boolean;
    messageId?: string;
    statusCode?: number;
    error?: string;
}
