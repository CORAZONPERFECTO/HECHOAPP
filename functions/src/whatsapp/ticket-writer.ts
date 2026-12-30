import * as admin from "firebase-admin";
import { getDominicanDateKeys } from "./cost-guard";
import { computeMissingFields } from "./draft-schema";
import { WHATSAPP_DRAFTS_SUBCOLLECTION, WHATSAPP_SESSIONS_COLLECTION } from "./session-store";
import { AuthorizedCollaborator, DraftFieldKey, TechnicalReportDraft } from "./types";

export const TICKETS_COLLECTION = "tickets";
export const TICKET_EVENTS_COLLECTION = "ticketEvents";
export const AUDIT_LOGS_COLLECTION = "auditLogs";
export const COUNTERS_COLLECTION = "counters";

export interface StoredTicketRecord {
    id: string;
    ticketNumber?: string;
    number?: string;
    clientId?: string;
    clientName?: string;
    locationId?: string;
    locationName?: string;
    locationArea?: string;
    locationZone?: string;
    specificLocation?: string;
    serviceType?: string;
    priority?: string;
    status?: string;
    description?: string;
    diagnosis?: string;
    solution?: string;
    recommendations?: string;
    technicianId?: string;
    technicianName?: string;
    tecnicoAsignadoId?: string;
}

export interface TicketCommitTransaction {
    // --- Read phase (all reads MUST execute before any writes in Firestore transactions) ---
    getDraft(uid: string, draftKey: string): Promise<TechnicalReportDraft | null>;
    getTicket(ticketId: string): Promise<StoredTicketRecord | null>;
    getCounter(counterDocId: string): Promise<number>;

    // --- Write phase ---
    generateTicketId(): string;
    setCounter(counterDocId: string, nextCount: number, metadata: Record<string, unknown>): void;
    updateTicket(ticketId: string, patch: Record<string, unknown>): void;
    createTicket(ticketId: string, doc: Record<string, unknown>): void;
    setTicketEvent(eventId: string, doc: Record<string, unknown>): void;
    setAuditLog(logId: string, doc: Record<string, unknown>): void;
    saveDraft(draft: TechnicalReportDraft): void;
    clearSession(uid: string, nowIso: string): void;
}

export interface TicketWriterStore {
    runAtomicCommit<T>(fn: (tx: TicketCommitTransaction) => Promise<T>): Promise<T>;
}

export type CommitErrorCode = "DRAFT_NOT_FOUND" | "INCOMPLETE_DRAFT" | "TICKET_NOT_FOUND" | "ACCESS_DENIED";

export interface CommitDraftResult {
    ok: boolean;
    alreadyCommitted?: boolean;
    errorCode?: CommitErrorCode;
    missingFields?: DraftFieldKey[];
    ticketId?: string;
    ticketNumber?: string;
    eventId?: string;
    isSubticket?: boolean;
    isDraftRecord?: boolean;
    parentTicketNumber?: string | null;
    validationStatus?: "PENDING_VALIDATION" | "VALIDATED";
    draft?: TechnicalReportDraft;
}

function stripUndefined<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((item) => stripUndefined(item)) as unknown as T;
    }
    if (value && typeof value === "object") {
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (v !== undefined) {
                clean[k] = stripUndefined(v);
            }
        }
        return clean as T;
    }
    return value;
}

export function createFirestoreTicketWriterStore(db: FirebaseFirestore.Firestore): TicketWriterStore {
    return {
        async runAtomicCommit<T>(fn: (tx: TicketCommitTransaction) => Promise<T>): Promise<T> {
            return db.runTransaction(async (t) => {
                const tx: TicketCommitTransaction = {
                    async getDraft(uid, draftKey) {
                        const ref = db
                            .collection(WHATSAPP_SESSIONS_COLLECTION)
                            .doc(uid)
                            .collection(WHATSAPP_DRAFTS_SUBCOLLECTION)
                            .doc(draftKey);
                        const snap = await t.get(ref);
                        return snap.exists ? (snap.data() as TechnicalReportDraft) : null;
                    },
                    async getTicket(ticketId) {
                        const ref = db.collection(TICKETS_COLLECTION).doc(ticketId);
                        const snap = await t.get(ref);
                        if (!snap.exists) return null;
                        return { id: snap.id, ...(snap.data() as Record<string, unknown>) } as StoredTicketRecord;
                    },
                    async getCounter(counterDocId) {
                        const ref = db.collection(COUNTERS_COLLECTION).doc(counterDocId);
                        const snap = await t.get(ref);
                        return snap.exists ? Number(snap.data()?.count || 0) : 0;
                    },
                    generateTicketId() {
                        return db.collection(TICKETS_COLLECTION).doc().id;
                    },
                    setCounter(counterDocId, nextCount, metadata) {
                        const ref = db.collection(COUNTERS_COLLECTION).doc(counterDocId);
                        t.set(
                            ref,
                            {
                                count: nextCount,
                                ...stripUndefined(metadata),
                                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                            },
                            { merge: true }
                        );
                    },
                    updateTicket(ticketId, patch) {
                        const ref = db.collection(TICKETS_COLLECTION).doc(ticketId);
                        t.update(ref, {
                            ...stripUndefined(patch),
                            lastWhatsappReportAt: admin.firestore.FieldValue.serverTimestamp(),
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        });
                    },
                    createTicket(ticketId, doc) {
                        const ref = db.collection(TICKETS_COLLECTION).doc(ticketId);
                        t.set(ref, {
                            ...stripUndefined(doc),
                            lastWhatsappReportAt: admin.firestore.FieldValue.serverTimestamp(),
                            createdAt: admin.firestore.FieldValue.serverTimestamp(),
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        });
                    },
                    setTicketEvent(eventId, doc) {
                        const ref = db.collection(TICKET_EVENTS_COLLECTION).doc(eventId);
                        t.set(ref, {
                            ...stripUndefined(doc),
                            timestamp: admin.firestore.FieldValue.serverTimestamp(),
                        });
                    },
                    setAuditLog(logId, doc) {
                        const ref = db.collection(AUDIT_LOGS_COLLECTION).doc(logId);
                        t.set(ref, {
                            ...stripUndefined(doc),
                            createdAt: admin.firestore.FieldValue.serverTimestamp(),
                        });
                    },
                    saveDraft(draft) {
                        const ref = db
                            .collection(WHATSAPP_SESSIONS_COLLECTION)
                            .doc(draft.uid)
                            .collection(WHATSAPP_DRAFTS_SUBCOLLECTION)
                            .doc(draft.draftKey);
                        t.set(
                            ref,
                            {
                                ...stripUndefined(draft),
                                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                            },
                            { merge: true }
                        );
                    },
                    clearSession(uid, nowIso) {
                        const ref = db.collection(WHATSAPP_SESSIONS_COLLECTION).doc(uid);
                        t.set(
                            ref,
                            {
                                uid,
                                activeDraftKey: null,
                                state: "IDLE",
                                pendingTextBuffer: null,
                                disambiguationCandidateIds: [],
                                updatedAtIso: nowIso,
                                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                            },
                            { merge: true }
                        );
                    },
                };

                return fn(tx);
            });
        },
    };
}

function appendStructuredNote(existing: string | undefined, addition: string, stampLabel: string): string {
    const cleanAddition = addition.trim();
    const cleanExisting = (existing || "").trim();
    if (!cleanAddition) return cleanExisting;
    if (!cleanExisting) return cleanAddition;
    if (cleanExisting.includes(cleanAddition)) return cleanExisting;
    return `${cleanExisting}\n\n[${stampLabel}]\n${cleanAddition}`;
}

function buildProvenanceSummary(draft: TechnicalReportDraft): Record<string, string> {
    const summary: Record<string, string> = {};
    for (const [key, field] of Object.entries(draft.fields)) {
        if (field) {
            summary[key] = field.provenance;
        }
    }
    return summary;
}

function buildReportEventDescription(draft: TechnicalReportDraft, collaborator: AuthorizedCollaborator): string {
    const f = draft.fields;
    const materialsText =
        f.materialsUsed?.value === "NINGUNO"
            ? "Ninguno"
            : Array.isArray(f.materialsUsed?.value)
                ? f.materialsUsed.value.join(", ")
                : "No especificado";
    const pendingText = f.pendingWork?.value?.hasPending
        ? f.pendingWork.value.details || "Sí (requiere seguimiento)"
        : "Sin trabajos pendientes";

    return [
        `Reporte técnico registrado vía WhatsApp por ${collaborator.name}:`,
        `• Equipo: ${f.equipmentRef?.value || "No especificado"}`,
        `• Falla reportada: ${f.reportedFault?.value || "No especificada"}`,
        `• Diagnóstico: ${f.technicalDiagnosis?.value || "No especificado"}`,
        `• Trabajo realizado: ${f.workPerformed?.value || "No especificado"}`,
        `• Materiales: ${materialsText}`,
        `• Pruebas realizadas: ${f.testsPerformed?.value || "No especificadas"}`,
        `• Pendientes: ${pendingText}`,
    ].join("\n");
}

function formatPendingRecommendation(draft: TechnicalReportDraft): string {
    const pw = draft.fields.pendingWork?.value;
    if (!pw || !pw.hasPending) return "";
    return pw.details ? `Trabajo pendiente: ${pw.details}` : "Queda trabajo pendiente por validar/programar.";
}

function isAuthorizedForTicket(collaborator: AuthorizedCollaborator, ticket: StoredTicketRecord): boolean {
    if (collaborator.isManager) return true;
    return ticket.technicianId === collaborator.uid || ticket.tecnicoAsignadoId === collaborator.uid;
}

function pad3(n: number): string {
    return String(n).padStart(3, "0");
}

/**
 * Atomically and idempotently commits a confirmed WhatsApp draft into HECHOAPP Firestore collections:
 * - `EXISTING_TICKET`: updates diagnosis/solution/tests/materials without auto-closing (`COMPLETED` forbidden).
 * - `SUBTICKET_DRAFT`: creates linked subticket `TK-YYYY-MM-DD-XXX-S1` inheriting client/villa from parent ticket.
 * - `NEW_TICKET_DRAFT`: creates `BOR-YYYY-MM-DD-XXX` (`PENDING_VALIDATION`) for technicians or `TK-YYYY-MM-DD-XXX` for managers.
 *
 * Financial fields are never written. Every commit records `ticketEvents` and `auditLogs`.
 */
export async function commitDraftToHechoApp(params: {
    store: TicketWriterStore;
    collaborator: AuthorizedCollaborator;
    draftKey: string;
    wamid: string;
    now?: Date;
}): Promise<CommitDraftResult> {
    const { store, collaborator, draftKey, wamid } = params;
    const now = params.now || new Date();
    const nowIso = now.toISOString();
    const { dayKey } = getDominicanDateKeys(now);
    const stampLabel = `WhatsApp ${dayKey} — ${collaborator.name}`;

    return store.runAtomicCommit(async (tx) => {
        // --- PHASE 1: ALL READS FIRST ---
        const draft = await tx.getDraft(collaborator.uid, draftKey);
        if (!draft) {
            return { ok: false, errorCode: "DRAFT_NOT_FOUND" };
        }

        // Strict idempotency guard: retries or double confirmations return existing record
        if (draft.status === "COMMITTED" && draft.committedTicketId && draft.committedTicketNumber) {
            return {
                ok: true,
                alreadyCommitted: true,
                ticketId: draft.committedTicketId,
                ticketNumber: draft.committedTicketNumber,
                eventId: draft.committedEventId || undefined,
                isSubticket: draft.mode === "SUBTICKET_DRAFT",
                isDraftRecord: draft.mode !== "EXISTING_TICKET" && !collaborator.isManager,
                parentTicketNumber: draft.parentTicketNumber,
                validationStatus: collaborator.isManager && draft.mode !== "EXISTING_TICKET" ? "VALIDATED" : "PENDING_VALIDATION",
                draft,
            };
        }

        const missingFields = computeMissingFields(draft);
        if (missingFields.length > 0) {
            return { ok: false, errorCode: "INCOMPLETE_DRAFT", missingFields, draft };
        }

        const f = draft.fields;
        const provenanceSummary = buildProvenanceSummary(draft);
        const eventDescription = buildReportEventDescription(draft, collaborator);
        const safeDraftIdSegment = draft.draftKey.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
        const eventId = `wa_evt_${safeDraftIdSegment}`;
        const auditId = `wa_audit_${safeDraftIdSegment}`;

        // MODE A: Report on an existing authorized ticket
        if (draft.mode === "EXISTING_TICKET") {
            if (!draft.ticketId) {
                return { ok: false, errorCode: "TICKET_NOT_FOUND", draft };
            }
            const existingTicket = await tx.getTicket(draft.ticketId);
            if (!existingTicket) {
                return { ok: false, errorCode: "TICKET_NOT_FOUND", draft };
            }
            if (!isAuthorizedForTicket(collaborator, existingTicket)) {
                return { ok: false, errorCode: "ACCESS_DENIED", draft };
            }

            // --- WRITES (Mode A) ---
            const ticketNumber = existingTicket.ticketNumber || existingTicket.number || draft.ticketNumber || existingTicket.id;
            const nextStatus = existingTicket.status === "OPEN" ? "IN_PROGRESS" : existingTicket.status || "IN_PROGRESS";
            const pendingNote = formatPendingRecommendation(draft);

            const solutionCombined = [
                f.workPerformed?.value || "",
                f.testsPerformed?.value ? `Pruebas: ${f.testsPerformed.value}` : "",
            ]
                .filter(Boolean)
                .join("\n");

            const patch: Record<string, unknown> = {
                status: nextStatus,
                diagnosis: appendStructuredNote(existingTicket.diagnosis, f.technicalDiagnosis?.value || "", stampLabel),
                solution: appendStructuredNote(existingTicket.solution, solutionCombined, stampLabel),
                validationStatus: "PENDING_VALIDATION",
                sourceDraftKey: draft.draftKey,
                whatsappEquipmentRef: f.equipmentRef?.value || null,
                whatsappMaterialsReported: f.materialsUsed?.value || "NINGUNO",
                whatsappTestsPerformed: f.testsPerformed?.value || null,
            };

            if (pendingNote) {
                patch.recommendations = appendStructuredNote(existingTicket.recommendations, pendingNote, stampLabel);
            }

            tx.updateTicket(existingTicket.id, patch);

            tx.setTicketEvent(eventId, {
                ticketId: existingTicket.id,
                userId: collaborator.uid,
                userName: collaborator.name,
                type: "COMMENT",
                description: eventDescription,
                metadata: {
                    source: "WHATSAPP",
                    mode: draft.mode,
                    draftKey: draft.draftKey,
                    wamid,
                    provenance: provenanceSummary,
                },
            });

            tx.setAuditLog(auditId, {
                action: "WHATSAPP_REPORT_COMMITTED",
                entityType: "ticket",
                entityId: existingTicket.id,
                ticketNumber,
                actorUid: collaborator.uid,
                actorName: collaborator.name,
                actorRole: collaborator.role,
                draftKey: draft.draftKey,
                wamid,
                mode: draft.mode,
                previousStatus: existingTicket.status || null,
                newStatus: nextStatus,
                provenance: provenanceSummary,
            });

            const committedDraft: TechnicalReportDraft = {
                ...draft,
                status: "COMMITTED",
                missingFields: [],
                lastAskedField: null,
                correctionMode: false,
                committedTicketId: existingTicket.id,
                committedTicketNumber: ticketNumber,
                committedEventId: eventId,
                committedAtIso: nowIso,
                updatedAtIso: nowIso,
            };
            tx.saveDraft(committedDraft);
            tx.clearSession(collaborator.uid, nowIso);

            return {
                ok: true,
                alreadyCommitted: false,
                ticketId: existingTicket.id,
                ticketNumber,
                eventId,
                isSubticket: false,
                isDraftRecord: false,
                parentTicketNumber: null,
                validationStatus: "PENDING_VALIDATION",
                draft: committedDraft,
            };
        }

        // MODE B: Subticket linked to a parent ticket (`TK-...-S1`)
        if (draft.mode === "SUBTICKET_DRAFT") {
            const parentTicket = draft.parentTicketId ? await tx.getTicket(draft.parentTicketId) : null;
            if (parentTicket && !isAuthorizedForTicket(collaborator, parentTicket)) {
                return { ok: false, errorCode: "ACCESS_DENIED", draft };
            }

            const counterId = parentTicket ? `subtickets-${parentTicket.id}` : `drafts-${dayKey}`;
            const currentCount = await tx.getCounter(counterId);
            const nextCount = currentCount + 1;

            const parentNumber = parentTicket
                ? parentTicket.ticketNumber || parentTicket.number || draft.parentTicketNumber || parentTicket.id
                : null;
            const ticketNumber = parentTicket && parentNumber
                ? `${parentNumber}-S${nextCount}`
                : `BOR-${dayKey}-${pad3(nextCount)}`;

            const newTicketId = tx.generateTicketId();
            const isDraftRecord = !collaborator.isManager;
            const validationStatus: "PENDING_VALIDATION" | "VALIDATED" = collaborator.isManager
                ? "VALIDATED"
                : "PENDING_VALIDATION";

            // --- WRITES (Mode B) ---
            tx.setCounter(counterId, nextCount, {
                date: dayKey,
                parentTicketId: parentTicket?.id || null,
            });

            const pendingNote = formatPendingRecommendation(draft);
            const newTicketDoc: Record<string, unknown> = {
                ticketNumber,
                number: ticketNumber,
                clientId: parentTicket?.clientId || undefined,
                clientName: parentTicket?.clientName || draft.clientName || f.clientOrLocationRef?.value || "Cliente por validar",
                locationId: parentTicket?.locationId || undefined,
                locationName: parentTicket?.locationName || draft.locationLabel || f.clientOrLocationRef?.value || "Ubicación por validar",
                locationArea: parentTicket?.locationArea || undefined,
                locationZone: parentTicket?.locationZone || undefined,
                specificLocation: parentTicket?.specificLocation || undefined,
                serviceType: draft.serviceType || "REPARACION",
                priority: "MEDIUM",
                status: "OPEN",
                description: f.reportedFault?.value || "Servicio adicional reportado en campo vía WhatsApp",
                diagnosis: f.technicalDiagnosis?.value || "",
                solution: [
                    f.workPerformed?.value || "",
                    f.testsPerformed?.value ? `Pruebas: ${f.testsPerformed.value}` : "",
                ]
                    .filter(Boolean)
                    .join("\n"),
                recommendations: pendingNote || undefined,
                checklist: [],
                photos: [],
                technicianId: collaborator.uid,
                technicianName: collaborator.name,
                tecnicoAsignadoId: collaborator.uid,
                creadoPorId: collaborator.uid,
                isSubticket: true,
                parentTicketId: parentTicket?.id || undefined,
                parentTicketNumber: parentNumber || undefined,
                isDraft: isDraftRecord,
                validationStatus,
                sourceChannel: "WHATSAPP",
                sourceDraftKey: draft.draftKey,
                whatsappEquipmentRef: f.equipmentRef?.value || null,
                whatsappMaterialsReported: f.materialsUsed?.value || "NINGUNO",
                whatsappTestsPerformed: f.testsPerformed?.value || null,
            };

            tx.createTicket(newTicketId, newTicketDoc);

            tx.setTicketEvent(eventId, {
                ticketId: newTicketId,
                userId: collaborator.uid,
                userName: collaborator.name,
                type: "CREACION",
                description: `Subticket ${ticketNumber} creado desde WhatsApp.\n${eventDescription}`,
                metadata: {
                    source: "WHATSAPP",
                    mode: draft.mode,
                    parentTicketId: parentTicket?.id || null,
                    parentTicketNumber: parentNumber,
                    draftKey: draft.draftKey,
                    wamid,
                    provenance: provenanceSummary,
                },
            });

            if (parentTicket) {
                tx.setTicketEvent(`${eventId}_parent`, {
                    ticketId: parentTicket.id,
                    userId: collaborator.uid,
                    userName: collaborator.name,
                    type: "COMMENT",
                    description: `➕ Servicio adicional registrado como Subticket ${ticketNumber} por ${collaborator.name} (${isDraftRecord ? "pendiente de validación" : "validado"}).`,
                    metadata: {
                        source: "WHATSAPP",
                        subticketId: newTicketId,
                        subticketNumber: ticketNumber,
                        draftKey: draft.draftKey,
                        wamid,
                    },
                });
            }

            tx.setAuditLog(auditId, {
                action: "WHATSAPP_SUBTICKET_CREATED",
                entityType: "ticket",
                entityId: newTicketId,
                ticketNumber,
                parentTicketId: parentTicket?.id || null,
                parentTicketNumber: parentNumber,
                actorUid: collaborator.uid,
                actorName: collaborator.name,
                actorRole: collaborator.role,
                draftKey: draft.draftKey,
                wamid,
                isDraft: isDraftRecord,
                validationStatus,
                provenance: provenanceSummary,
            });

            const committedDraft: TechnicalReportDraft = {
                ...draft,
                status: "COMMITTED",
                missingFields: [],
                lastAskedField: null,
                correctionMode: false,
                committedTicketId: newTicketId,
                committedTicketNumber: ticketNumber,
                committedEventId: eventId,
                committedAtIso: nowIso,
                updatedAtIso: nowIso,
            };
            tx.saveDraft(committedDraft);
            tx.clearSession(collaborator.uid, nowIso);

            return {
                ok: true,
                alreadyCommitted: false,
                ticketId: newTicketId,
                ticketNumber,
                eventId,
                isSubticket: true,
                isDraftRecord,
                parentTicketNumber: parentNumber,
                validationStatus,
                draft: committedDraft,
            };
        }

        // MODE C: New unscheduled ticket (`BOR-YYYY-MM-DD-XXX` for tech, `TK-YYYY-MM-DD-XXX` for manager)
        const isManager = collaborator.isManager;
        const counterId = isManager ? `tickets-${dayKey}` : `drafts-${dayKey}`;
        const currentCount = await tx.getCounter(counterId);
        const nextCount = currentCount + 1;
        const ticketNumber = isManager
            ? `TK-${dayKey}-${pad3(nextCount)}`
            : `BOR-${dayKey}-${pad3(nextCount)}`;

        const newTicketId = tx.generateTicketId();
        const isDraftRecord = !isManager;
        const validationStatus: "PENDING_VALIDATION" | "VALIDATED" = isManager
            ? "VALIDATED"
            : "PENDING_VALIDATION";

        // --- WRITES (Mode C) ---
        tx.setCounter(counterId, nextCount, { date: dayKey });

        const locationRef = f.clientOrLocationRef?.value || draft.locationLabel || "Ubicación por validar";
        const pendingNote = formatPendingRecommendation(draft);

        tx.createTicket(newTicketId, {
            ticketNumber,
            number: ticketNumber,
            clientName: draft.clientName || locationRef,
            locationName: locationRef,
            specificLocation: locationRef,
            serviceType: draft.serviceType || "REPARACION",
            priority: "MEDIUM",
            status: "OPEN",
            description: f.reportedFault?.value || "Servicio reportado vía WhatsApp",
            diagnosis: f.technicalDiagnosis?.value || "",
            solution: [
                f.workPerformed?.value || "",
                f.testsPerformed?.value ? `Pruebas: ${f.testsPerformed.value}` : "",
            ]
                .filter(Boolean)
                .join("\n"),
            recommendations: pendingNote || undefined,
            checklist: [],
            photos: [],
            technicianId: collaborator.uid,
            technicianName: collaborator.name,
            tecnicoAsignadoId: collaborator.uid,
            creadoPorId: collaborator.uid,
            isSubticket: false,
            isDraft: isDraftRecord,
            validationStatus,
            sourceChannel: "WHATSAPP",
            sourceDraftKey: draft.draftKey,
            whatsappEquipmentRef: f.equipmentRef?.value || null,
            whatsappMaterialsReported: f.materialsUsed?.value || "NINGUNO",
            whatsappTestsPerformed: f.testsPerformed?.value || null,
        });

        tx.setTicketEvent(eventId, {
            ticketId: newTicketId,
            userId: collaborator.uid,
            userName: collaborator.name,
            type: "CREACION",
            description: `${isDraftRecord ? "Borrador" : "Orden"} ${ticketNumber} creado desde WhatsApp.\n${eventDescription}`,
            metadata: {
                source: "WHATSAPP",
                mode: draft.mode,
                draftKey: draft.draftKey,
                wamid,
                isDraft: isDraftRecord,
                provenance: provenanceSummary,
            },
        });

        tx.setAuditLog(auditId, {
            action: isDraftRecord ? "WHATSAPP_DRAFT_TICKET_CREATED" : "WHATSAPP_TICKET_CREATED",
            entityType: "ticket",
            entityId: newTicketId,
            ticketNumber,
            actorUid: collaborator.uid,
            actorName: collaborator.name,
            actorRole: collaborator.role,
            draftKey: draft.draftKey,
            wamid,
            isDraft: isDraftRecord,
            validationStatus,
            provenance: provenanceSummary,
        });

        const committedDraft: TechnicalReportDraft = {
            ...draft,
            status: "COMMITTED",
            missingFields: [],
            lastAskedField: null,
            correctionMode: false,
            committedTicketId: newTicketId,
            committedTicketNumber: ticketNumber,
            committedEventId: eventId,
            committedAtIso: nowIso,
            updatedAtIso: nowIso,
        };
        tx.saveDraft(committedDraft);
        tx.clearSession(collaborator.uid, nowIso);

        return {
            ok: true,
            alreadyCommitted: false,
            ticketId: newTicketId,
            ticketNumber,
            eventId,
            isSubticket: false,
            isDraftRecord,
            parentTicketNumber: null,
            validationStatus,
            draft: committedDraft,
        };
    });
}
