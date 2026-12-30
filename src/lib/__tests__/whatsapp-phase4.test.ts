import { describe, expect, it, vi } from "vitest";
import { AiModelRunner } from "../../../functions/src/whatsapp/ai-orchestrator";
import { ContextStore, RawTicketRecord } from "../../../functions/src/whatsapp/context-service";
import { processCollaboratorTurn } from "../../../functions/src/whatsapp/conversation-engine";
import { CostStore, DEFAULT_AI_BUDGET_CONFIG } from "../../../functions/src/whatsapp/cost-guard";
import { SessionStore } from "../../../functions/src/whatsapp/session-store";
import {
    notifySupervisorsOnCommit,
    SupervisorNotifierStore,
    SupervisorRecipient,
} from "../../../functions/src/whatsapp/supervisor-notifier";
import {
    commitDraftToHechoApp,
    StoredTicketRecord,
    TicketCommitTransaction,
    TicketWriterStore,
} from "../../../functions/src/whatsapp/ticket-writer";
import type {
    AuthorizedCollaborator,
    TechnicalReportDraft,
    WhatsappOpsEventType,
    WhatsappSessionDoc,
} from "../../../functions/src/whatsapp/types";

const TECH_COLLAB: AuthorizedCollaborator = {
    uid: "tech-1",
    name: "Carlos Mendoza",
    email: "carlos@hecho.com",
    phoneE164: "18095551234",
    role: "TECNICO",
    isManager: false,
};

const MANAGER_COLLAB: AuthorizedCollaborator = {
    uid: "mgr-1",
    name: "Luis Admin",
    email: "lcaa27@gmail.com",
    phoneE164: "18095550000",
    role: "ADMIN",
    isManager: true,
};

const FIXED_NOW = new Date("2026-12-30T16:30:00.000Z");

function makeCompleteDraft(overrides: Partial<TechnicalReportDraft> = {}): TechnicalReportDraft {
    const iso = FIXED_NOW.toISOString();
    return {
        draftKey: "ticket_t1",
        uid: "tech-1",
        mode: "EXISTING_TICKET",
        status: "AWAITING_CONFIRMATION",
        ticketId: "t1",
        ticketNumber: "TK-2026-12-30-001",
        parentTicketId: null,
        parentTicketNumber: null,
        clientName: "Condominio Las Olas",
        locationLabel: "Bávaro • Apto B301",
        serviceType: "REPARACION",
        fields: {
            clientOrLocationRef: { value: "Condominio Las Olas — Apto B301", provenance: "EXISTING", updatedAtIso: iso },
            equipmentRef: { value: "Split Inverter 18,000 BTU sala", provenance: "DECLARED", updatedAtIso: iso },
            reportedFault: { value: "Liqueo de agua en unidad interior", provenance: "EXISTING", updatedAtIso: iso },
            technicalDiagnosis: { value: "Tubería de drenaje obstruida con lama", provenance: "DECLARED", updatedAtIso: iso },
            workPerformed: { value: "Desobstrucción y lavado a presión de drenaje y bandeja", provenance: "DECLARED", updatedAtIso: iso },
            materialsUsed: { value: "NINGUNO", provenance: "DECLARED", updatedAtIso: iso },
            testsPerformed: { value: "Prueba de drenaje con agua y 20 min de enfriamiento sin goteo", provenance: "DECLARED", updatedAtIso: iso },
            pendingWork: { value: { hasPending: false, details: null }, provenance: "DECLARED", updatedAtIso: iso },
        },
        missingFields: [],
        lastAskedField: null,
        correctionMode: false,
        turnCount: 3,
        rawNotesHistory: ["Limpié drenaje tapado en Apto B301"],
        createdAtIso: iso,
        updatedAtIso: iso,
        ...overrides,
    };
}

/**
 * In-memory Firestore transaction simulator that enforces Firestore's strict
 * "all reads must execute before any writes" invariant.
 */
function createMockWorld(initial?: {
    tickets?: StoredTicketRecord[];
    drafts?: TechnicalReportDraft[];
    counters?: Record<string, number>;
    supervisors?: SupervisorRecipient[];
}) {
    const tickets = new Map<string, Record<string, unknown>>(
        (initial?.tickets || []).map((t) => [t.id, structuredClone(t) as unknown as Record<string, unknown>])
    );
    const drafts = new Map<string, TechnicalReportDraft>(
        (initial?.drafts || []).map((d) => [`${d.uid}:${d.draftKey}`, structuredClone(d)])
    );
    const sessions = new Map<string, WhatsappSessionDoc>();
    const counters = new Map<string, number>(Object.entries(initial?.counters || {}));
    const ticketEvents = new Map<string, Record<string, unknown>>();
    const auditLogs = new Map<string, Record<string, unknown>>();
    const notifications = new Map<string, Record<string, unknown>>();
    let idSeq = 1;

    const ticketWriterStore: TicketWriterStore = {
        async runAtomicCommit<T>(fn: (tx: TicketCommitTransaction) => Promise<T>): Promise<T> {
            let writeStarted = false;
            const assertReadPhase = () => {
                if (writeStarted) {
                    throw new Error("Firestore transaction violation: read executed after write!");
                }
            };

            const tx: TicketCommitTransaction = {
                async getDraft(uid, draftKey) {
                    assertReadPhase();
                    const found = drafts.get(`${uid}:${draftKey}`);
                    return found ? structuredClone(found) : null;
                },
                async getTicket(ticketId) {
                    assertReadPhase();
                    const found = tickets.get(ticketId);
                    return found ? (structuredClone(found) as unknown as StoredTicketRecord) : null;
                },
                async getCounter(counterDocId) {
                    assertReadPhase();
                    return counters.get(counterDocId) || 0;
                },
                generateTicketId() {
                    return `gen_ticket_${idSeq++}`;
                },
                setCounter(counterDocId, nextCount) {
                    writeStarted = true;
                    counters.set(counterDocId, nextCount);
                },
                updateTicket(ticketId, patch) {
                    writeStarted = true;
                    const prev = tickets.get(ticketId) || {};
                    tickets.set(ticketId, { ...prev, ...patch });
                },
                createTicket(ticketId, doc) {
                    writeStarted = true;
                    tickets.set(ticketId, { id: ticketId, ...doc });
                },
                setTicketEvent(eventId, doc) {
                    writeStarted = true;
                    ticketEvents.set(eventId, doc);
                },
                setAuditLog(logId, doc) {
                    writeStarted = true;
                    auditLogs.set(logId, doc);
                },
                saveDraft(draft) {
                    writeStarted = true;
                    drafts.set(`${draft.uid}:${draft.draftKey}`, structuredClone(draft));
                },
                clearSession(uid, nowIso) {
                    writeStarted = true;
                    sessions.set(uid, {
                        uid,
                        activeDraftKey: null,
                        state: "IDLE",
                        pendingTextBuffer: null,
                        disambiguationCandidateIds: [],
                        updatedAtIso: nowIso,
                    });
                },
            };

            return fn(tx);
        },
    };

    const sessionStore: SessionStore = {
        async getSession(uid) {
            return sessions.get(uid) || null;
        },
        async saveSession(session) {
            sessions.set(session.uid, structuredClone(session));
        },
        async getDraft(uid, draftKey) {
            const d = drafts.get(`${uid}:${draftKey}`);
            return d ? structuredClone(d) : null;
        },
        async saveDraft(draft) {
            drafts.set(`${draft.uid}:${draft.draftKey}`, structuredClone(draft));
        },
        async listDrafts(uid) {
            return Array.from(drafts.entries())
                .filter(([k]) => k.startsWith(`${uid}:`))
                .map(([, v]) => structuredClone(v));
        },
    };

    const supervisorNotifierStore: SupervisorNotifierStore = {
        async listActiveSupervisors() {
            return initial?.supervisors || [
                { uid: "sup-1", name: "Ana Supervisor", role: "SUPERVISOR" },
                { uid: "mgr-1", name: "Luis Admin", role: "ADMIN" },
            ];
        },
        async saveNotification(uid, notificationId, payload) {
            notifications.set(`${uid}:${notificationId}`, payload);
        },
    };

    return {
        tickets,
        drafts,
        sessions,
        counters,
        ticketEvents,
        auditLogs,
        notifications,
        ticketWriterStore,
        sessionStore,
        supervisorNotifierStore,
    };
}

describe("WhatsApp Ops — Phase 4 Transactional Registration, Subtickets, Drafts & Supervisor Alerts", () => {
    it("commits EXISTING_TICKET report without auto-closing, preserves prior diagnosis, writes audit trail, and never touches financial fields", async () => {
        const world = createMockWorld({
            tickets: [
                {
                    id: "t1",
                    ticketNumber: "TK-2026-12-30-001",
                    clientName: "Condominio Las Olas",
                    locationName: "Bávaro",
                    specificLocation: "Apto B301",
                    status: "OPEN",
                    diagnosis: "Inspección inicial pendiente",
                    technicianId: "tech-1",
                },
            ],
            drafts: [makeCompleteDraft()],
        });

        const res = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: TECH_COLLAB,
            draftKey: "ticket_t1",
            wamid: "wamid-commit-1",
            now: FIXED_NOW,
        });

        expect(res.ok).toBe(true);
        expect(res.alreadyCommitted).toBe(false);
        expect(res.ticketId).toBe("t1");
        expect(res.ticketNumber).toBe("TK-2026-12-30-001");

        const updatedTicket = world.tickets.get("t1")!;
        // Must transition OPEN -> IN_PROGRESS, NEVER COMPLETED
        expect(updatedTicket.status).toBe("IN_PROGRESS");
        expect(updatedTicket.validationStatus).toBe("PENDING_VALIDATION");
        expect(String(updatedTicket.diagnosis)).toContain("Inspección inicial pendiente");
        expect(String(updatedTicket.diagnosis)).toContain("Tubería de drenaje obstruida");
        expect(String(updatedTicket.solution)).toContain("Desobstrucción y lavado");
        expect(updatedTicket.whatsappEquipmentRef).toBe("Split Inverter 18,000 BTU sala");
        // Financial fields must never be written
        expect("revenue" in updatedTicket).toBe(false);
        expect("totalCost" in updatedTicket).toBe(false);
        expect("laborRate" in updatedTicket).toBe(false);
        expect("billingStatus" in updatedTicket).toBe(false);

        // Audit trail & TicketEvents created
        expect(world.ticketEvents.size).toBe(1);
        expect(world.auditLogs.size).toBe(1);
        expect(world.drafts.get("tech-1:ticket_t1")?.status).toBe("COMMITTED");
        expect(world.sessions.get("tech-1")?.activeDraftKey).toBeNull();
    });

    it("is strictly idempotent on duplicate confirmation retries (never creates duplicate tickets or events)", async () => {
        const world = createMockWorld({
            tickets: [
                {
                    id: "t1",
                    ticketNumber: "TK-2026-12-30-001",
                    clientName: "Hotel Paraíso",
                    locationName: "Cap Cana",
                    specificLocation: "Villa 12",
                    status: "IN_PROGRESS",
                    technicianId: "tech-1",
                },
            ],
            drafts: [
                makeCompleteDraft({
                    draftKey: "subticket_t1_1",
                    mode: "SUBTICKET_DRAFT",
                    ticketId: null,
                    ticketNumber: null,
                    parentTicketId: "t1",
                    parentTicketNumber: "TK-2026-12-30-001",
                }),
            ],
        });

        const first = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: TECH_COLLAB,
            draftKey: "subticket_t1_1",
            wamid: "wamid-sub-1",
            now: FIXED_NOW,
        });
        const second = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: TECH_COLLAB,
            draftKey: "subticket_t1_1",
            wamid: "wamid-sub-1-retry",
            now: FIXED_NOW,
        });

        expect(first.ok).toBe(true);
        expect(first.ticketNumber).toBe("TK-2026-12-30-001-S1");
        expect(second.ok).toBe(true);
        expect(second.alreadyCommitted).toBe(true);
        expect(second.ticketId).toBe(first.ticketId);
        expect(second.ticketNumber).toBe("TK-2026-12-30-001-S1");
        // Only parent + 1 subticket exist (not 2 subtickets!)
        expect(world.tickets.size).toBe(2);
        expect(world.counters.get("subtickets-t1")).toBe(1);
    });

    it("creates sequential subtickets (-S1, -S2) inheriting parent client/villa and logging events on both tickets", async () => {
        const world = createMockWorld({
            tickets: [
                {
                    id: "parent-1",
                    ticketNumber: "TK-2026-12-30-010",
                    clientId: "cli-99",
                    clientName: "Hotel Paraíso",
                    locationId: "loc-12",
                    locationName: "Cap Cana",
                    locationArea: "Punta Cana",
                    specificLocation: "Villa 12",
                    status: "IN_PROGRESS",
                    technicianId: "tech-1",
                },
            ],
            drafts: [
                makeCompleteDraft({
                    draftKey: "sub_a",
                    mode: "SUBTICKET_DRAFT",
                    ticketId: null,
                    ticketNumber: null,
                    parentTicketId: "parent-1",
                    parentTicketNumber: "TK-2026-12-30-010",
                }),
                makeCompleteDraft({
                    draftKey: "sub_b",
                    mode: "SUBTICKET_DRAFT",
                    ticketId: null,
                    ticketNumber: null,
                    parentTicketId: "parent-1",
                    parentTicketNumber: "TK-2026-12-30-010",
                }),
            ],
        });

        const s1 = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: TECH_COLLAB,
            draftKey: "sub_a",
            wamid: "w-s1",
            now: FIXED_NOW,
        });
        const s2 = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: TECH_COLLAB,
            draftKey: "sub_b",
            wamid: "w-s2",
            now: FIXED_NOW,
        });

        expect(s1.ticketNumber).toBe("TK-2026-12-30-010-S1");
        expect(s2.ticketNumber).toBe("TK-2026-12-30-010-S2");

        const createdS1 = world.tickets.get(s1.ticketId!)!;
        expect(createdS1.isSubticket).toBe(true);
        expect(createdS1.isDraft).toBe(true);
        expect(createdS1.validationStatus).toBe("PENDING_VALIDATION");
        expect(createdS1.clientId).toBe("cli-99");
        expect(createdS1.clientName).toBe("Hotel Paraíso");
        expect(createdS1.specificLocation).toBe("Villa 12");
        expect(createdS1.parentTicketId).toBe("parent-1");

        // 2 events per subticket (CREACION on subticket + COMMENT on parent) = 4 events
        expect(world.ticketEvents.size).toBe(4);
    });

    it("creates BOR-YYYY-MM-DD-XXX draft for technician and official TK-YYYY-MM-DD-XXX for manager on NEW_TICKET_DRAFT", async () => {
        const world = createMockWorld({
            drafts: [
                makeCompleteDraft({
                    draftKey: "new_tech_1",
                    uid: "tech-1",
                    mode: "NEW_TICKET_DRAFT",
                    ticketId: null,
                    ticketNumber: null,
                }),
                makeCompleteDraft({
                    draftKey: "new_mgr_1",
                    uid: "mgr-1",
                    mode: "NEW_TICKET_DRAFT",
                    ticketId: null,
                    ticketNumber: null,
                }),
            ],
        });

        const techRes = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: TECH_COLLAB,
            draftKey: "new_tech_1",
            wamid: "w-nt",
            now: FIXED_NOW,
        });
        expect(techRes.ok).toBe(true);
        expect(techRes.ticketNumber).toBe("BOR-2026-12-30-001");
        expect(techRes.isDraftRecord).toBe(true);
        expect(world.tickets.get(techRes.ticketId!)?.validationStatus).toBe("PENDING_VALIDATION");

        const mgrRes = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: MANAGER_COLLAB,
            draftKey: "new_mgr_1",
            wamid: "w-nm",
            now: FIXED_NOW,
        });
        expect(mgrRes.ok).toBe(true);
        expect(mgrRes.ticketNumber).toBe("TK-2026-12-30-001");
        expect(mgrRes.isDraftRecord).toBe(false);
        expect(world.tickets.get(mgrRes.ticketId!)?.validationStatus).toBe("VALIDATED");
    });

    it("enforces RBAC ownership and rejects incomplete drafts with zero writes", async () => {
        const world = createMockWorld({
            tickets: [
                {
                    id: "other-ticket",
                    ticketNumber: "TK-2026-12-30-099",
                    clientName: "Otro Cliente",
                    status: "OPEN",
                    technicianId: "tech-999",
                },
            ],
            drafts: [
                makeCompleteDraft({ draftKey: "ticket_other", ticketId: "other-ticket" }),
                makeCompleteDraft({
                    draftKey: "incomplete_1",
                    fields: {
                        equipmentRef: { value: "Split", provenance: "DECLARED", updatedAtIso: FIXED_NOW.toISOString() },
                    },
                }),
            ],
        });

        const denied = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: TECH_COLLAB,
            draftKey: "ticket_other",
            wamid: "w-deny",
            now: FIXED_NOW,
        });
        expect(denied.ok).toBe(false);
        expect(denied.errorCode).toBe("ACCESS_DENIED");
        expect(world.ticketEvents.size).toBe(0);

        const incomplete = await commitDraftToHechoApp({
            store: world.ticketWriterStore,
            collaborator: TECH_COLLAB,
            draftKey: "incomplete_1",
            wamid: "w-inc",
            now: FIXED_NOW,
        });
        expect(incomplete.ok).toBe(false);
        expect(incomplete.errorCode).toBe("INCOMPLETE_DRAFT");
        expect(incomplete.missingFields?.length).toBeGreaterThan(0);
    });

    it("notifies active supervisors in-app and executes end-to-end confirmation inside conversation-engine", async () => {
        const world = createMockWorld({
            tickets: [
                {
                    id: "t1",
                    ticketNumber: "TK-2026-12-30-001",
                    clientName: "Condominio Las Olas",
                    locationName: "Bávaro",
                    specificLocation: "Apto B301",
                    status: "OPEN",
                    technicianId: "tech-1",
                },
            ],
            drafts: [makeCompleteDraft()],
        });

        await world.sessionStore.saveSession({
            uid: "tech-1",
            activeDraftKey: "ticket_t1",
            state: "AWAITING_CONFIRMATION",
            pendingTextBuffer: null,
            disambiguationCandidateIds: [],
            updatedAtIso: FIXED_NOW.toISOString(),
        });

        const rawTickets: RawTicketRecord[] = [
            {
                id: "t1",
                ticketNumber: "TK-2026-12-30-001",
                clientName: "Condominio Las Olas",
                locationName: "Bávaro",
                specificLocation: "Apto B301",
                status: "OPEN",
                technicianId: "tech-1",
            },
        ];

        const contextStore: ContextStore = {
            async getTicketsForTechnician() { return rawTickets; },
            async getRecentTickets() { return rawTickets; },
            async getTicketById(id) { return rawTickets.find((t) => t.id === id) || null; },
            async getProjectsForTechnician() { return []; },
            async getRecentProjects() { return []; },
        };

        const costStore: CostStore = {
            async getBudgetConfig() { return DEFAULT_AI_BUDGET_CONFIG; },
            async getMonthlySpendUsd() { return 0; },
            async getUserDailySpendUsd() { return 0; },
            async appendLedgerAndIncrement() {},
        };

        const aiRunner: AiModelRunner = {
            runJsonExtraction: vi.fn(async () => ({ rawText: "{}", inputTokens: 0, outputTokens: 0 })),
        };

        const events: WhatsappOpsEventType[] = [];

        const turn = await processCollaboratorTurn(
            {
                contextStore,
                sessionStore: world.sessionStore,
                costStore,
                aiRunner,
                ticketWriterStore: world.ticketWriterStore,
                supervisorNotifierStore: world.supervisorNotifierStore,
                logEvent: async (evt) => { events.push(evt); },
                now: () => FIXED_NOW,
            },
            TECH_COLLAB,
            { type: "interactive", text: "", interactiveReplyId: "draft_confirm" },
            "wamid-e2e-confirm"
        );

        expect(turn.intentType).toBe("CONFIRM_DRAFT");
        expect(turn.reply.body).toContain("Informe técnico registrado en HECHO App");
        expect(turn.reply.body).toContain("TK-2026-12-30-001");
        expect(turn.reply.body).toContain("Supervisores notificados en HECHO App (2)");
        // Zero AI cost on confirmation!
        expect(aiRunner.runJsonExtraction).not.toHaveBeenCalled();
        expect(events).toContain("DRAFT_COMMITTED");
        expect(events).toContain("SUPERVISOR_NOTIFIED");

        // Both active supervisors received In-App notifications pointing to /tickets/t1
        expect(world.notifications.size).toBe(2);
        const supNotif = world.notifications.get("sup-1:wa_notif_ticket_t1")!;
        expect(supNotif.link).toBe("/tickets/t1");
        expect(String(supNotif.title)).toContain("TK-2026-12-30-001");

        // Direct test of sole-admin self-visibility fallback
        const soleAdminRes = await notifySupervisorsOnCommit({
            store: {
                async listActiveSupervisors() { return [{ uid: "mgr-1", name: "Luis Admin", role: "ADMIN" }]; },
                async saveNotification() {},
            },
            collaborator: MANAGER_COLLAB,
            mode: "NEW_TICKET_DRAFT",
            ticketId: "t-new",
            ticketNumber: "TK-2026-12-30-002",
            draftKey: "new_1",
            isDraftRecord: false,
        });
        expect(soleAdminRes.notifiedCount).toBe(1);
    });
});
