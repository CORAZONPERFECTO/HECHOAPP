import { describe, expect, it, vi } from "vitest";
import { AiModelRunner, parseJsonLenient } from "../../../functions/src/whatsapp/ai-orchestrator";
import { ContextStore, RawProjectRecord, RawTicketRecord } from "../../../functions/src/whatsapp/context-service";
import { processCollaboratorTurn } from "../../../functions/src/whatsapp/conversation-engine";
import {
    checkAiBudget,
    CostStore,
    DEFAULT_AI_BUDGET_CONFIG,
    estimateGeminiCostUsd,
    recordAiUsage,
} from "../../../functions/src/whatsapp/cost-guard";
import {
    computeMissingFields,
    createTechnicalDraft,
    mergeDraftExtraction,
    sanitizeAiExtraction,
} from "../../../functions/src/whatsapp/draft-schema";
import { parsePhase3Intent } from "../../../functions/src/whatsapp/replies";
import { SessionStore } from "../../../functions/src/whatsapp/session-store";
import type {
    AiBudgetConfig,
    AiUsageLedgerEntry,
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

const SAMPLE_TICKETS: RawTicketRecord[] = [
    {
        id: "t1",
        ticketNumber: "TK-2026-12-30-001",
        clientName: "Hotel Paraíso",
        locationName: "Cap Cana",
        specificLocation: "Villa 12",
        locationArea: "Punta Cana",
        serviceType: "MANTENIMIENTO",
        status: "IN_PROGRESS",
        priority: "HIGH",
        description: "Mantenimiento preventivo Split habitación principal",
        technicianId: "tech-1",
        technicianName: "Carlos Mendoza",
    },
    {
        id: "t2",
        ticketNumber: "TK-2026-12-30-002",
        clientName: "Condominio Las Olas",
        locationName: "Bávaro",
        specificLocation: "Apto B301",
        locationArea: "Bávaro",
        serviceType: "REPARACION",
        status: "OPEN",
        priority: "URGENT",
        description: "Liqueo de agua en aire acondicionado",
        technicianId: "tech-1",
        technicianName: "Carlos Mendoza",
    },
];

function createInMemoryContextStore(tickets: RawTicketRecord[] = SAMPLE_TICKETS): ContextStore {
    const projects: RawProjectRecord[] = [];
    return {
        async getTicketsForTechnician(uid) {
            return tickets.filter((t) => t.technicianId === uid || t.tecnicoAsignadoId === uid);
        },
        async getRecentTickets() {
            return tickets;
        },
        async getTicketById(id) {
            return tickets.find((t) => t.id === id) || null;
        },
        async getProjectsForTechnician() {
            return projects;
        },
        async getRecentProjects() {
            return projects;
        },
    };
}

function createInMemorySessionStore(): {
    store: SessionStore;
    sessions: Map<string, WhatsappSessionDoc>;
    drafts: Map<string, TechnicalReportDraft>;
} {
    const sessions = new Map<string, WhatsappSessionDoc>();
    const drafts = new Map<string, TechnicalReportDraft>();

    const store: SessionStore = {
        async getSession(uid) {
            return sessions.get(uid) || null;
        },
        async saveSession(session) {
            sessions.set(session.uid, structuredClone(session));
        },
        async getDraft(uid, draftKey) {
            return drafts.get(`${uid}:${draftKey}`) || null;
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

    return { store, sessions, drafts };
}

function createInMemoryCostStore(initial?: {
    config?: Partial<AiBudgetConfig>;
    monthlySpend?: number;
    userDailySpend?: number;
}): { store: CostStore; ledger: AiUsageLedgerEntry[] } {
    const config: AiBudgetConfig = { ...DEFAULT_AI_BUDGET_CONFIG, ...(initial?.config || {}) };
    let monthly = initial?.monthlySpend ?? 0;
    let userDaily = initial?.userDailySpend ?? 0;
    const ledger: AiUsageLedgerEntry[] = [];

    const store: CostStore = {
        async getBudgetConfig() {
            return config;
        },
        async getMonthlySpendUsd() {
            return monthly;
        },
        async getUserDailySpendUsd() {
            return userDaily;
        },
        async appendLedgerAndIncrement(entry) {
            ledger.push(entry);
            monthly += entry.estimatedCostUsd;
            userDaily += entry.estimatedCostUsd;
        },
    };

    return { store, ledger };
}

describe("WhatsApp Ops — Phase 3 Conversational Intelligence, Multi-Ticket Drafts & Cost Guard", () => {
    describe("Schema sanitization & prompt-injection defense", () => {
        it("strips injected administrative fields (status, revenue, approved, role) from AI output", () => {
            const maliciousPayload = {
                equipmentRef: "Split 18,000 BTU sala",
                reportedFault: "Liqueo de agua",
                technicalDiagnosis: "Drenaje obstruido",
                workPerformed: "Limpieza de drenaje con presión",
                status: "COMPLETED",
                revenue: 999999,
                approved: true,
                role: "ADMIN",
                deleteTicket: true,
                inferredFields: ["equipmentRef"],
            };

            const sanitized = sanitizeAiExtraction(maliciousPayload);
            expect(sanitized.equipmentRef).toBe("Split 18,000 BTU sala");
            expect(sanitized.inferredFields).toEqual(["equipmentRef"]);
            expect("status" in sanitized).toBe(false);
            expect("revenue" in sanitized).toBe(false);
            expect("approved" in sanitized).toBe(false);
            expect("role" in sanitized).toBe(false);
            expect("deleteTicket" in sanitized).toBe(false);
        });

        it("parses JSON wrapped in markdown fences leniently and falls back safely on garbage", () => {
            const fenced = '```json\n{"equipmentRef": "Manejadora 5 Ton"}\n```';
            expect(parseJsonLenient(fenced)).toEqual({ equipmentRef: "Manejadora 5 Ton" });
            expect(parseJsonLenient("not valid json")).toEqual({});
        });
    });

    describe("Provenance tracking & deterministic missing fields", () => {
        it("pre-populates EXISTING ticket fields, preserves DECLARED values over INFERRED, and allows corrections", () => {
            const draft = createTechnicalDraft({
                uid: "tech-1",
                mode: "EXISTING_TICKET",
                ticket: {
                    id: "t2",
                    ticketNumber: "TK-2026-12-30-002",
                    clientName: "Condominio Las Olas",
                    locationName: "Bávaro",
                    specificLocation: "Apto B301",
                    locationArea: "Bávaro",
                    serviceType: "REPARACION",
                    status: "OPEN",
                    priority: "URGENT",
                    description: "Liqueo de agua en aire acondicionado",
                    technicianId: "tech-1",
                    technicianName: "Carlos",
                    checklistTotal: 0,
                    checklistCompleted: 0,
                    photosCount: 0,
                    hasDiagnosis: false,
                    hasSolution: false,
                    isSubticket: false,
                    parentTicketNumber: null,
                },
                nowIso: "2026-12-30T15:00:00.000Z",
            });

            // `clientOrLocationRef` and `reportedFault` come pre-filled as EXISTING
            expect(draft.fields.clientOrLocationRef?.provenance).toBe("EXISTING");
            expect(draft.fields.reportedFault?.provenance).toBe("EXISTING");
            expect(draft.missingFields).not.toContain("reportedFault");
            expect(draft.missingFields).toContain("equipmentRef");

            // Merge first extraction with an inferred equipmentRef and declared diagnosis/work
            const step1 = mergeDraftExtraction(
                draft,
                {
                    equipmentRef: "Aire acondicionado",
                    technicalDiagnosis: "Drenaje obstruido",
                    workPerformed: "Limpieza completa de línea de drenaje",
                    inferredFields: ["equipmentRef"],
                },
                "Encontré el drenaje obstruido y lo limpié",
                "2026-12-30T15:01:00.000Z"
            );

            expect(step1.fields.equipmentRef?.provenance).toBe("INFERRED");
            expect(step1.fields.technicalDiagnosis?.provenance).toBe("DECLARED");

            // Explicit declaration overwrites INFERRED with DECLARED
            const step2 = mergeDraftExtraction(
                step1,
                { equipmentRef: "Split Inverter 18,000 BTU sala", inferredFields: [] },
                "Es un Split Inverter 18,000 BTU de la sala",
                "2026-12-30T15:02:00.000Z"
            );
            expect(step2.fields.equipmentRef?.value).toBe("Split Inverter 18,000 BTU sala");
            expect(step2.fields.equipmentRef?.provenance).toBe("DECLARED");

            // Subsequent INFERRED attempt must NOT overwrite an already DECLARED value
            const step3 = mergeDraftExtraction(
                step2,
                { equipmentRef: "Equipo genérico", inferredFields: ["equipmentRef"] },
                "Ya quedó enfriando",
                "2026-12-30T15:03:00.000Z"
            );
            expect(step3.fields.equipmentRef?.value).toBe("Split Inverter 18,000 BTU sala");
            expect(computeMissingFields(step3)).toEqual(["materialsUsed", "testsPerformed", "pendingWork"]);
        });
    });

    describe("Multi-ticket session isolation, pause/resume & confirmation flow", () => {
        it("completes guided report on Apto B301, pauses for Villa 12 without mixing data, resumes, and confirms READY_FOR_WRITE", async () => {
            const contextStore = createInMemoryContextStore();
            const { store: sessionStore, drafts } = createInMemorySessionStore();
            const { store: costStore, ledger } = createInMemoryCostStore();
            const events: Array<{ event: WhatsappOpsEventType; details: Record<string, unknown> }> = [];

            const aiResponses = [
                // Turn 1: Apto B301 initial natural message
                JSON.stringify({
                    locationOrTicketHint: "Apto B301",
                    equipmentRef: "Split 18,000 BTU sala",
                    reportedFault: "Liqueo de agua",
                    technicalDiagnosis: "Drenaje obstruido",
                    workPerformed: "Limpieza de tubería de drenaje",
                    inferredFields: [],
                    suggestedFollowUpQuestion: "¿Utilizaste algún material o repuesto?",
                }),
                // Turn 3: Villa 12 separate ticket while Apto B301 is paused
                JSON.stringify({
                    locationOrTicketHint: "Villa 12",
                    equipmentRef: "Split 24,000 BTU master",
                    technicalDiagnosis: "Filtros y serpentín sucios",
                    workPerformed: "Lavado químico de serpentín y filtros",
                    inferredFields: [],
                }),
                // Turn 7: Back on Apto B301, technician reports test results
                JSON.stringify({
                    testsPerformed: "Prueba de drenaje con agua y 20 min de operación normal sin goteo",
                    inferredFields: [],
                }),
            ];

            let callIdx = 0;
            const aiRunner: AiModelRunner = {
                runJsonExtraction: vi.fn(async () => ({
                    rawText: aiResponses[callIdx++] || "{}",
                    inputTokens: 450,
                    outputTokens: 120,
                })),
            };

            const deps = {
                contextStore,
                sessionStore,
                costStore,
                aiRunner,
                logEvent: async (event: WhatsappOpsEventType, details: Record<string, unknown>) => {
                    events.push({ event, details });
                },
                now: () => new Date("2026-12-30T16:00:00.000Z"),
            };

            // 1. Technician sends natural language report for Apto B301
            const t1 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                {
                    type: "text",
                    text: "Estoy en el apartamento B301. El aire tiene un liqueo de agua. Encontré el drenaje obstruido, lo limpié y ahora está funcionando correctamente",
                    interactiveReplyId: null,
                },
                "wamid-1"
            );
            expect(t1.reply.kind).toBe("buttons");
            expect(t1.reply.body).toContain("TK-2026-12-30-002");
            expect(t1.reply.body).toContain("Drenaje obstruido");
            expect(t1.reply.body).toContain("¿Utilizaste algún material");
            expect(aiRunner.runJsonExtraction).toHaveBeenCalledTimes(1);

            // 2. Technician pauses Apto B301 ($0 AI cost)
            const t2 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "interactive", text: "", interactiveReplyId: "draft_pause" },
                "wamid-2"
            );
            expect(t2.reply.body).toContain("Borrador pausado");
            expect(drafts.get("tech-1:ticket_t2")?.status).toBe("PAUSED");
            expect(aiRunner.runJsonExtraction).toHaveBeenCalledTimes(1);

            // 3. Technician starts working on Villa 12 (different ticket!)
            const t3 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                {
                    type: "text",
                    text: "En Villa 12 lavé el serpentín y filtros del Split 24,000 BTU master",
                    interactiveReplyId: null,
                },
                "wamid-3"
            );
            expect(t3.reply.body).toContain("TK-2026-12-30-001");
            expect(drafts.get("tech-1:ticket_t1")?.fields.workPerformed?.value).toContain("Lavado químico");

            // 4. Technician lists open drafts ($0 AI cost) — sees both Apto B301 and Villa 12
            const t4 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "text", text: "borradores", interactiveReplyId: null },
                "wamid-4"
            );
            expect(t4.reply.kind).toBe("list");
            if (t4.reply.kind === "list") {
                expect(t4.reply.sections[0].rows).toHaveLength(2);
            }

            // 5. Technician resumes Apto B301 — Villa 12 is auto-paused and Apto B301 fields remain intact & unmixed!
            const t5 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "interactive", text: "", interactiveReplyId: "draft_resume:ticket_t2" },
                "wamid-5"
            );
            expect(t5.reply.body).toContain("Pausé tu borrador anterior (TK-2026-12-30-001)");
            expect(t5.reply.body).toContain("Drenaje obstruido");
            expect(t5.reply.body).not.toContain("Lavado químico");
            expect(drafts.get("tech-1:ticket_t1")?.status).toBe("PAUSED");

            // 6. Technician taps "Sin materiales" quick button ($0 AI cost!)
            const t6 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "interactive", text: "", interactiveReplyId: "draft_no_materials" },
                "wamid-6"
            );
            expect(t6.reply.body).toContain("Materiales registrados: *Ninguno*");
            expect(aiRunner.runJsonExtraction).toHaveBeenCalledTimes(2); // still 2!

            // 7. Technician reports test results (AI call #3)
            const t7 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                {
                    type: "text",
                    text: "Hice prueba de drenaje con agua y lo dejé 20 minutos sin goteo",
                    interactiveReplyId: null,
                },
                "wamid-7"
            );
            expect(t7.reply.body).toContain("Faltan 1 dato(s)");

            // 8. Technician taps "Sin pendientes" quick button ($0 AI cost!) -> triggers full confirmation summary
            const t8 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "interactive", text: "", interactiveReplyId: "draft_no_pending" },
                "wamid-8"
            );
            expect(t8.reply.kind).toBe("buttons");
            expect(t8.reply.body).toContain("Resumen del informe");
            expect(t8.reply.body).toContain("¿Confirmas que estos datos son correctos?");
            expect(drafts.get("tech-1:ticket_t2")?.status).toBe("AWAITING_CONFIRMATION");

            // 9. Technician confirms -> marks READY_FOR_WRITE (Phase 3 boundary)
            const t9 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "interactive", text: "", interactiveReplyId: "draft_confirm" },
                "wamid-9"
            );
            expect(t9.reply.body).toContain("Borrador confirmado y validado");
            expect(drafts.get("tech-1:ticket_t2")?.status).toBe("READY_FOR_WRITE");
            // Villa 12 remains untouched and PAUSED
            expect(drafts.get("tech-1:ticket_t1")?.status).toBe("PAUSED");
            expect(drafts.get("tech-1:ticket_t1")?.fields.equipmentRef?.value).toBe("Split 24,000 BTU master");

            // Ledger recorded exactly 3 AI calls
            expect(ledger).toHaveLength(3);
            expect(events.some((e) => e.event === "DRAFT_READY_FOR_WRITE")).toBe(true);
        });
    });

    describe("Disambiguation (2+ matches and 0 matches)", () => {
        it("asks user to pick from an Interactive List when 2 tickets share Villa 12, then extracts buffered report", async () => {
            const duplicateVillaTickets: RawTicketRecord[] = [
                {
                    id: "v1",
                    ticketNumber: "TK-2026-12-30-101",
                    clientName: "Hotel Paraíso",
                    locationName: "Cap Cana",
                    specificLocation: "Villa 12",
                    serviceType: "MANTENIMIENTO",
                    status: "OPEN",
                    priority: "MEDIUM",
                    description: "Split sala",
                    technicianId: "tech-1",
                },
                {
                    id: "v2",
                    ticketNumber: "TK-2026-12-30-102",
                    clientName: "Hotel Paraíso",
                    locationName: "Cap Cana",
                    specificLocation: "Villa 12",
                    serviceType: "REPARACION",
                    status: "IN_PROGRESS",
                    priority: "HIGH",
                    description: "Split habitación 2",
                    technicianId: "tech-1",
                },
            ];

            const { store: sessionStore } = createInMemorySessionStore();
            const { store: costStore } = createInMemoryCostStore();
            const aiRunner: AiModelRunner = {
                runJsonExtraction: vi.fn(async () => ({
                    rawText: JSON.stringify({
                        locationOrTicketHint: "Villa 12",
                        equipmentRef: "Split habitación 2",
                        technicalDiagnosis: "Capacitor dañado",
                        workPerformed: "Reemplazo de capacitor 45uF",
                        materialsUsed: ["Capacitor 45uF"],
                    }),
                    inputTokens: 300,
                    outputTokens: 90,
                })),
            };

            const deps = {
                contextStore: createInMemoryContextStore(duplicateVillaTickets),
                sessionStore,
                costStore,
                aiRunner,
                logEvent: async () => {},
            };

            const first = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "text", text: "En Villa 12 cambié el capacitor de 45uF", interactiveReplyId: null },
                "wamid-d1"
            );
            expect(first.intentType).toBe("DISAMBIGUATE_TICKETS");
            expect(first.reply.kind).toBe("list");
            if (first.reply.kind === "list") {
                expect(first.reply.sections[0].rows.map((r) => r.id)).toEqual([
                    "disambig_ticket:v1",
                    "disambig_ticket:v2",
                ]);
            }

            // User picks v2 -> buffered text is immediately extracted into v2
            const second = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "interactive", text: "", interactiveReplyId: "disambig_ticket:v2" },
                "wamid-d2"
            );
            expect(second.reply.body).toContain("TK-2026-12-30-102");
            expect(second.reply.body).toContain("Capacitor 45uF");
        });

        it("offers Subticket / New Ticket Draft / Choose Order when 0 active tickets match", async () => {
            const { store: sessionStore, drafts } = createInMemorySessionStore();
            const { store: costStore } = createInMemoryCostStore();
            const aiRunner: AiModelRunner = {
                runJsonExtraction: vi.fn(async () => ({
                    rawText: JSON.stringify({
                        locationOrTicketHint: "Torre Azul Piso 8",
                        clientOrLocationRef: "Torre Azul Piso 8",
                        reportedFault: "Equipo no enciende",
                        technicalDiagnosis: "Breaker disparado y contactor quemado",
                        workPerformed: "Cambio de contactor",
                    }),
                    inputTokens: 250,
                    outputTokens: 80,
                })),
            };

            const deps = {
                contextStore: createInMemoryContextStore(SAMPLE_TICKETS),
                sessionStore,
                costStore,
                aiRunner,
                logEvent: async () => {},
            };

            const res1 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "text", text: "Emergencia en Torre Azul Piso 8, cambié contactor quemado", interactiveReplyId: null },
                "wamid-nm1"
            );
            expect(res1.intentType).toBe("DISAMBIGUATE_NO_MATCH");
            expect(res1.reply.kind).toBe("buttons");
            if (res1.reply.kind === "buttons") {
                expect(res1.reply.buttons.map((b) => b.id)).toEqual([
                    "draft_mode_subticket",
                    "draft_mode_new",
                    "menu_tickets",
                ]);
            }

            // User taps "Borrador nuevo" -> creates NEW_TICKET_DRAFT and extracts buffered report
            const res2 = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "interactive", text: "", interactiveReplyId: "draft_mode_new" },
                "wamid-nm2"
            );
            expect(res2.reply.body).toContain("Borrador de ticket nuevo");
            expect(res2.reply.body).toContain("Torre Azul Piso 8");
            expect(Array.from(drafts.values())[0].mode).toBe("NEW_TICKET_DRAFT");
        });
    });

    describe("AI Cost Guard & graceful degradation", () => {
        it("calculates Gemini Flash-Lite cost accurately and triggers 70%/90% alerts before hard cap", async () => {
            expect(estimateGeminiCostUsd("gemini-3.5-flash-lite", 1_000_000, 1_000_000)).toBeCloseTo(0.75, 5);

            const { store: warnStore } = createInMemoryCostStore({ monthlySpend: 18.0 }); // 72% of $25
            const warnCheck = await checkAiBudget(warnStore, "tech-1");
            expect(warnCheck.allowed).toBe(true);
            expect(warnCheck.alertThresholdCrossed).toBe(0.7);

            const { store: highStore } = createInMemoryCostStore({ monthlySpend: 23.0 }); // 92% of $25
            const highCheck = await checkAiBudget(highStore, "tech-1");
            expect(highCheck.allowed).toBe(true);
            expect(highCheck.alertThresholdCrossed).toBe(0.9);

            const { store: cappedStore } = createInMemoryCostStore({ monthlySpend: 25.0 });
            const cappedCheck = await checkAiBudget(cappedStore, "tech-1");
            expect(cappedCheck.allowed).toBe(false);
            expect(cappedCheck.reason).toBe("MONTHLY_CAP_EXCEEDED");

            const { store: dailyCappedStore } = createInMemoryCostStore({ userDailySpend: 1.5 });
            const dailyCheck = await checkAiBudget(dailyCappedStore, "tech-1");
            expect(dailyCheck.allowed).toBe(false);
            expect(dailyCheck.reason).toBe("USER_DAILY_CAP_EXCEEDED");

            const { store: disabledStore } = createInMemoryCostStore({ config: { aiEnabled: false } });
            const disabledCheck = await checkAiBudget(disabledStore, "tech-1");
            expect(disabledCheck.allowed).toBe(false);
            expect(disabledCheck.reason).toBe("AI_DISABLED");

            const { store: usageStore, ledger } = createInMemoryCostStore();
            const entry = await recordAiUsage(usageStore, {
                uid: "tech-1",
                ticketId: "t1",
                draftKey: "ticket_t1",
                model: "gemini-3.5-flash-lite",
                task: "EXTRACT_REPORT",
                inputTokens: 1000,
                outputTokens: 500,
                now: new Date("2026-12-30T16:00:00.000Z"),
            });
            expect(ledger).toHaveLength(1);
            expect(entry.dayKey).toBe("2026-12-30");
            expect(entry.monthKey).toBe("2026-12");
        });

        it("blocks AI call when budget is exceeded while deterministic commands keep working at $0 AI cost", async () => {
            const { store: sessionStore } = createInMemorySessionStore();
            const { store: costStore } = createInMemoryCostStore({ monthlySpend: 26 });
            const aiRunner: AiModelRunner = {
                runJsonExtraction: vi.fn(async () => ({ rawText: "{}", inputTokens: 0, outputTokens: 0 })),
            };
            const events: WhatsappOpsEventType[] = [];

            const deps = {
                contextStore: createInMemoryContextStore(),
                sessionStore,
                costStore,
                aiRunner,
                logEvent: async (evt: WhatsappOpsEventType) => {
                    events.push(evt);
                },
            };

            const aiAttempt = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "text", text: "Limpié el drenaje en B301", interactiveReplyId: null },
                "wamid-b1"
            );
            expect(aiAttempt.intentType).toBe("AI_BUDGET_EXCEEDED");
            expect(aiAttempt.reply.body).toContain("modo ahorro");
            expect(aiRunner.runJsonExtraction).not.toHaveBeenCalled();
            expect(events).toContain("AI_BUDGET_EXCEEDED");

            // Deterministic command still succeeds with 0 AI calls
            const ticketsCmd = await processCollaboratorTurn(
                deps,
                TECH_COLLAB,
                { type: "text", text: "tickets", interactiveReplyId: null },
                "wamid-b2"
            );
            expect(ticketsCmd.intentType).toBe("LIST_TICKETS");
            expect(ticketsCmd.reply.kind).toBe("list");
            expect(aiRunner.runJsonExtraction).not.toHaveBeenCalled();
        });
    });

    describe("Phase 3 intent parser", () => {
        it("routes commands deterministically and sends natural field language to FREE_TEXT_REPORT", () => {
            expect(parsePhase3Intent({ type: "text", text: "borradores", interactiveReplyId: null })).toEqual({
                type: "LIST_DRAFTS",
            });
            expect(parsePhase3Intent({ type: "text", text: "pausar", interactiveReplyId: null })).toEqual({
                type: "PAUSE_DRAFT",
            });
            expect(
                parsePhase3Intent({ type: "audio", text: "", interactiveReplyId: null })
            ).toEqual({ type: "UNSUPPORTED_MEDIA", mediaType: "audio" });
            expect(
                parsePhase3Intent({
                    type: "text",
                    text: "El aire del B301 tiene un liqueo en la bandeja",
                    interactiveReplyId: null,
                })
            ).toEqual({
                type: "FREE_TEXT_REPORT",
                text: "El aire del B301 tiene un liqueo en la bandeja",
            });
        });
    });
});
