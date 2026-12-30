/**
 * Types for HECHOAPP WhatsApp Business Platform (Meta Cloud API v22.0) — Phases 1 & 2.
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
    phase: "PHASE_1_CONNECTIVITY" | "PHASE_2_IDENTITY_CONTEXT";
    collaboratorUid?: string | null;
    collaboratorRole?: string | null;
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
    | "PROCESSING_FAILED"
    | "UNAUTHORIZED_PHONE"
    | "COLLABORATOR_IDENTIFIED"
    | "CONTEXT_VIEWED"
    | "ACCESS_DENIED"
    | "PHONE_INDEX_SYNCED";

export interface WhatsappReplyButton {
    id: string;
    title: string; // Meta Cloud API limit: max 20 chars
}

export interface WhatsappListRow {
    id: string; // max 200 chars
    title: string; // Meta Cloud API limit: max 24 chars
    description?: string; // Meta Cloud API limit: max 72 chars
}

export interface WhatsappListSection {
    title: string; // Meta Cloud API limit: max 24 chars
    rows: WhatsappListRow[];
}

export interface MetaSendResult {
    ok: boolean;
    messageId?: string;
    statusCode?: number;
    error?: string;
}

export type AuthorizedStaffRole =
    | "ADMIN"
    | "GERENTE"
    | "GERENTE_TICKETS"
    | "SUPERVISOR"
    | "TECNICO"
    | "CONTRATISTA";

export interface AuthorizedCollaborator {
    uid: string;
    name: string;
    email: string | null;
    phoneE164: string;
    role: AuthorizedStaffRole;
    isManager: boolean;
}

export interface PhoneIndexDocument {
    uid: string;
    phoneE164: string;
    nombre: string;
    email: string | null;
    rol: string;
    activo: boolean;
    updatedAt?: FirebaseFirestore.FieldValue | FirebaseFirestore.Timestamp;
}

/**
 * Sanitized ticket representation safe for WhatsApp display.
 * Financial and internal pricing fields are intentionally excluded.
 */
export interface SanitizedTicketSummary {
    id: string;
    ticketNumber: string;
    clientName: string;
    locationName: string;
    specificLocation: string | null;
    locationArea: string | null;
    serviceType: string;
    status: string;
    priority: string;
    description: string;
    technicianId: string | null;
    technicianName: string | null;
    checklistTotal: number;
    checklistCompleted: number;
    photosCount: number;
    hasDiagnosis: boolean;
    hasSolution: boolean;
    isSubticket: boolean;
    parentTicketNumber: string | null;
}

export interface SanitizedProjectSummary {
    id: string;
    name: string;
    clientName: string;
    locationName: string;
    status: string;
    progressPercent: number | null;
}
