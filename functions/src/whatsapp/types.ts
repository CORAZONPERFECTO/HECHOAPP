/**
 * Types for HECHOAPP WhatsApp Business Platform (Meta Cloud API v22.0) — Phases 1, 2 & 3.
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
    phase:
        | "PHASE_1_CONNECTIVITY"
        | "PHASE_2_IDENTITY_CONTEXT"
        | "PHASE_3_AI_CONVERSATION"
        | "PHASE_4_REGISTRATION";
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
    | "PHONE_INDEX_SYNCED"
    | "AI_EXTRACTION_COMPLETED"
    | "AI_BUDGET_ALERT"
    | "AI_BUDGET_EXCEEDED"
    | "DRAFT_CREATED"
    | "DRAFT_UPDATED"
    | "DRAFT_PAUSED"
    | "DRAFT_RESUMED"
    | "DRAFT_READY_FOR_WRITE"
    | "DRAFT_COMMITTED"
    | "DRAFT_COMMIT_FAILED"
    | "SUPERVISOR_NOTIFIED"
    | "DRAFT_CANCELLED";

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

// --- Phase 3: Conversational Sessions, Provenanced Drafts & AI Cost Guard ---

export type DataProvenance =
    | "DECLARED"
    | "EXISTING"
    | "OBSERVED_MEDIA"
    | "INFERRED"
    | "PENDING_CONFIRMATION";

export interface ProvenancedValue<T> {
    value: T;
    provenance: DataProvenance;
    updatedAtIso: string;
}

export type DraftMode = "EXISTING_TICKET" | "SUBTICKET_DRAFT" | "NEW_TICKET_DRAFT";

export type DraftStatus =
    | "COLLECTING"
    | "PAUSED"
    | "AWAITING_CONFIRMATION"
    | "READY_FOR_WRITE"
    | "COMMITTED"
    | "CANCELLED";

export interface PendingWorkValue {
    hasPending: boolean;
    details?: string | null;
}

export interface TechnicalReportFields {
    clientOrLocationRef?: ProvenancedValue<string>;
    equipmentRef?: ProvenancedValue<string>;
    reportedFault?: ProvenancedValue<string>;
    technicalDiagnosis?: ProvenancedValue<string>;
    workPerformed?: ProvenancedValue<string>;
    materialsUsed?: ProvenancedValue<string[] | "NINGUNO">;
    testsPerformed?: ProvenancedValue<string>;
    pendingWork?: ProvenancedValue<PendingWorkValue>;
    evidenceNote?: ProvenancedValue<string>;
}

export type DraftFieldKey = keyof TechnicalReportFields;

export interface TechnicalReportDraft {
    draftKey: string;
    uid: string;
    mode: DraftMode;
    status: DraftStatus;
    ticketId: string | null;
    ticketNumber: string | null;
    parentTicketId: string | null;
    parentTicketNumber: string | null;
    clientName: string | null;
    locationLabel: string | null;
    serviceType: string | null;
    fields: TechnicalReportFields;
    missingFields: DraftFieldKey[];
    lastAskedField: DraftFieldKey | null;
    correctionMode: boolean;
    turnCount: number;
    rawNotesHistory: string[];
    committedTicketId?: string | null;
    committedTicketNumber?: string | null;
    committedEventId?: string | null;
    committedAtIso?: string | null;
    createdAtIso: string;
    updatedAtIso: string;
}

export type WhatsappSessionState =
    | "IDLE"
    | "DISAMBIGUATING"
    | "COLLECTING"
    | "AWAITING_CONFIRMATION";

export interface WhatsappSessionDoc {
    uid: string;
    activeDraftKey: string | null;
    state: WhatsappSessionState;
    pendingTextBuffer: string | null;
    disambiguationCandidateIds: string[];
    updatedAtIso: string;
}

export interface AiBudgetConfig {
    aiEnabled: boolean;
    monthlyCapUsd: number;
    dailyUserCapUsd: number;
    alertThresholds: number[]; // e.g. [0.7, 0.9]
}

export interface AiUsageLedgerEntry {
    uid: string;
    ticketId: string | null;
    draftKey: string | null;
    model: string;
    task: "EXTRACT_REPORT" | "SUMMARIZE_DRAFT";
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    dayKey: string; // YYYY-MM-DD
    monthKey: string; // YYYY-MM
    createdAtIso: string;
}
