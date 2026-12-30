import { describe, expect, it } from "vitest";
import {
    DirectoryStore,
    RawPersonnelRecord,
    RawUserRecord,
    resolveCollaboratorByPhone,
} from "../../../functions/src/whatsapp/directory";
import {
    ContextStore,
    getAuthorizedProjects,
    getAuthorizedTicketDetail,
    getAuthorizedTickets,
    RawProjectRecord,
    RawTicketRecord,
} from "../../../functions/src/whatsapp/context-service";
import {
    buildTicketDetailReply,
    buildTicketListReply,
    buildUnauthorizedReply,
    parsePhase2Intent,
} from "../../../functions/src/whatsapp/replies";
import { sanitizeWhatsappListSections } from "../../../functions/src/whatsapp/meta-client";
import type { AuthorizedCollaborator, PhoneIndexDocument } from "../../../functions/src/whatsapp/types";

function createMockDirectory(
    users: RawUserRecord[],
    personnel: RawPersonnelRecord[] = [],
    initialIndex: Record<string, PhoneIndexDocument> = {}
): { store: DirectoryStore; indexMap: Map<string, PhoneIndexDocument> } {
    const indexMap = new Map<string, PhoneIndexDocument>(Object.entries(initialIndex));
    const userMap = new Map<string, RawUserRecord>(users.map((u) => [u.uid, u]));

    const store: DirectoryStore = {
        async getPhoneIndex(phoneE164) {
            return indexMap.get(phoneE164) || null;
        },
        async setPhoneIndex(phoneE164, entry) {
            indexMap.set(phoneE164, entry);
        },
        async getUserById(uid) {
            return userMap.get(uid) || null;
        },
        async listUsers() {
            return users;
        },
        async listPersonnel() {
            return personnel;
        },
    };
    return { store, indexMap };
}

describe("WhatsApp Ops — Phase 2 Identity & RBAC Context", () => {
    describe("resolveCollaboratorByPhone", () => {
        it("resolves active technician via users.telefono fallback and warms whatsapp_phone_index", async () => {
            const { store, indexMap } = createMockDirectory([
                {
                    uid: "tech-1",
                    nombre: "Carlos Mendoza",
                    email: "carlos@hecho.com",
                    telefono: "809-555-1234",
                    rol: "TECNICO",
                    activo: true,
                },
            ]);

            const res = await resolveCollaboratorByPhone(store, "18095551234");
            expect(res.authorized).toBe(true);
            expect(res.source).toBe("USERS_FALLBACK");
            expect(res.collaborator).toMatchObject({
                uid: "tech-1",
                name: "Carlos Mendoza",
                role: "TECNICO",
                isManager: false,
            });
            expect(indexMap.get("18095551234")?.uid).toBe("tech-1");
        });

        it("resolves collaborator from personnel.phone linked by userId", async () => {
            const { store } = createMockDirectory(
                [
                    {
                        uid: "sup-1",
                        nombre: "Ana Supervisor",
                        email: "ana@hecho.com",
                        rol: "SUPERVISOR",
                        activo: true,
                    },
                ],
                [{ id: "p-1", userId: "sup-1", phone: "(829) 444-9999", active: true }]
            );

            const res = await resolveCollaboratorByPhone(store, "18294449999");
            expect(res.authorized).toBe(true);
            expect(res.source).toBe("PERSONNEL_FALLBACK");
            expect(res.collaborator?.isManager).toBe(true);
        });

        it("blocks deactivated users immediately even if present in phone index", async () => {
            const { store } = createMockDirectory(
                [
                    {
                        uid: "tech-old",
                        nombre: "Ex Técnico",
                        email: "ex@hecho.com",
                        telefono: "809-555-9999",
                        rol: "TECNICO",
                        activo: false,
                    },
                ],
                [],
                {
                    "18095559999": {
                        uid: "tech-old",
                        phoneE164: "18095559999",
                        nombre: "Ex Técnico",
                        email: "ex@hecho.com",
                        rol: "TECNICO",
                        activo: true,
                    },
                }
            );

            const res = await resolveCollaboratorByPhone(store, "18095559999");
            expect(res.authorized).toBe(false);
            expect(res.reason).toBe("INACTIVE_USER");
        });

        it("blocks CLIENTE, PROPERTY_MANAGER, and unregistered phone numbers", async () => {
            const { store } = createMockDirectory([
                {
                    uid: "client-1",
                    nombre: "Cliente Villa",
                    email: "cliente@villa.com",
                    telefono: "809-555-7777",
                    rol: "CLIENTE",
                    activo: true,
                },
            ]);

            const clientRes = await resolveCollaboratorByPhone(store, "18095557777");
            expect(clientRes.authorized).toBe(false);
            expect(clientRes.reason).toBe("UNAUTHORIZED_ROLE");

            const unknownRes = await resolveCollaboratorByPhone(store, "18090001111");
            expect(unknownRes.authorized).toBe(false);
            expect(unknownRes.reason).toBe("NOT_FOUND");
        });
    });

    describe("RBAC ticket & project context service", () => {
        const sampleTickets: RawTicketRecord[] = [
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
                description: "Liqueo de agua en Split de sala",
                technicianId: "tech-1",
                technicianName: "Carlos",
                checklist: [{ checked: true }, { checked: false }],
                photos: [{ url: "https://example.com/1.jpg" }],
                revenue: 25000,
                profitMargin: 42,
                totalCost: 14500,
                laborRate: 800,
            },
            {
                id: "t2",
                ticketNumber: "TK-2026-12-30-002",
                clientName: "Condominio Las Olas",
                locationName: "Bávaro",
                specificLocation: "Apto B301",
                serviceType: "REPARACION",
                status: "OPEN",
                priority: "URGENT",
                description: "No enfría condensador",
                technicianId: "tech-2",
                technicianName: "Pedro",
            },
            {
                id: "t3",
                ticketNumber: "TK-2026-12-29-009",
                clientName: "Hotel Paraíso",
                locationName: "Cap Cana",
                specificLocation: "Villa 12",
                serviceType: "MANTENIMIENTO",
                status: "COMPLETED",
                priority: "LOW",
                description: "Mantenimiento ya cerrado",
                technicianId: "tech-1",
            },
        ];

        const sampleProjects: RawProjectRecord[] = [
            {
                id: "proj-1",
                name: "Instalación VRF Torre Sol",
                clientName: "Constructora Este",
                locationName: "Cap Cana",
                status: "IN_PROGRESS",
                progress: 65,
                assignedTechnicianIds: ["tech-1"],
            },
            {
                id: "proj-2",
                name: "Proyecto Cerrado",
                clientName: "Otro",
                locationName: "Bávaro",
                status: "COMPLETED",
                assignedTechnicianIds: ["tech-1"],
            },
        ];

        const mockContextStore: ContextStore = {
            async getTicketsForTechnician(uid) {
                return sampleTickets.filter((t) => t.technicianId === uid || t.tecnicoAsignadoId === uid);
            },
            async getRecentTickets() {
                return sampleTickets;
            },
            async getTicketById(ticketId) {
                return sampleTickets.find((t) => t.id === ticketId) || null;
            },
            async getProjectsForTechnician(uid) {
                return sampleProjects.filter((p) => p.assignedTechnicianIds?.includes(uid));
            },
            async getRecentProjects() {
                return sampleProjects;
            },
        };

        const techCollab: AuthorizedCollaborator = {
            uid: "tech-1",
            name: "Carlos",
            email: "carlos@hecho.com",
            phoneE164: "18095551234",
            role: "TECNICO",
            isManager: false,
        };

        const managerCollab: AuthorizedCollaborator = {
            uid: "mgr-1",
            name: "Luis Admin",
            email: "lcaa27@gmail.com",
            phoneE164: "18095550000",
            role: "ADMIN",
            isManager: true,
        };

        it("scopes technician to only their active tickets and strips all financial fields", async () => {
            const tickets = await getAuthorizedTickets(mockContextStore, techCollab);
            expect(tickets).toHaveLength(1);
            expect(tickets[0].id).toBe("t1");
            expect(tickets[0].checklistCompleted).toBe(1);
            expect(tickets[0].checklistTotal).toBe(2);
            expect(tickets[0].photosCount).toBe(1);
            // Financial fields must never leak
            expect("revenue" in tickets[0]).toBe(false);
            expect("profitMargin" in tickets[0]).toBe(false);
            expect("totalCost" in tickets[0]).toBe(false);
            expect("laborRate" in tickets[0]).toBe(false);
        });

        it("denies technician access to another technician's ticket detail", async () => {
            const denied = await getAuthorizedTicketDetail(mockContextStore, techCollab, "t2");
            expect(denied).toEqual({ allowed: false, ticket: null });

            const allowed = await getAuthorizedTicketDetail(mockContextStore, techCollab, "t1");
            expect(allowed.allowed).toBe(true);
            expect(allowed.ticket?.ticketNumber).toBe("TK-2026-12-30-001");
        });

        it("allows manager to search active tickets by villa, zone, or client accent-insensitively", async () => {
            const byVilla = await getAuthorizedTickets(mockContextStore, managerCollab, "villa 12");
            expect(byVilla.map((t) => t.id)).toEqual(["t1"]);

            const byClientNoAccent = await getAuthorizedTickets(mockContextStore, managerCollab, "paraiso");
            expect(byClientNoAccent.map((t) => t.id)).toEqual(["t1"]);

            const byZone = await getAuthorizedTickets(mockContextStore, managerCollab, "bavaro");
            expect(byZone.map((t) => t.id)).toEqual(["t2"]);
        });

        it("returns only active assigned projects", async () => {
            const projects = await getAuthorizedProjects(mockContextStore, techCollab);
            expect(projects).toHaveLength(1);
            expect(projects[0].name).toBe("Instalación VRF Torre Sol");
            expect(projects[0].progressPercent).toBe(65);
        });
    });

    describe("Phase 2 intent parser, interactive replies, and Meta list clamping", () => {
        it("parses interactive callbacks and text commands cleanly", () => {
            expect(parsePhase2Intent({ text: "", interactiveReplyId: "ticket_select:t99" })).toEqual({
                type: "SELECT_TICKET",
                ticketId: "t99",
            });
            expect(parsePhase2Intent({ text: "buscar Villa 12", interactiveReplyId: null })).toEqual({
                type: "SEARCH_TICKETS",
                query: "Villa 12",
            });
            expect(parsePhase2Intent({ text: "proyectos", interactiveReplyId: null })).toEqual({
                type: "LIST_PROJECTS",
            });
            expect(parsePhase2Intent({ text: "ayuda", interactiveReplyId: null })).toEqual({
                type: "HELP",
            });
            expect(parsePhase2Intent({ text: "hola buenos dias", interactiveReplyId: null })).toEqual({
                type: "LIST_TICKETS",
            });
        });

        it("builds interactive list reply for active tickets and clean detail view", () => {
            const collab: AuthorizedCollaborator = {
                uid: "mgr-1",
                name: "Luis",
                email: "lcaa27@gmail.com",
                phoneE164: "18095550000",
                role: "ADMIN",
                isManager: true,
            };
            const ticket = {
                id: "t1",
                ticketNumber: "TK-2026-12-30-001",
                clientName: "Hotel Paraíso",
                locationName: "Cap Cana",
                specificLocation: "Villa 12",
                locationArea: "Punta Cana",
                serviceType: "MANTENIMIENTO",
                status: "IN_PROGRESS",
                priority: "HIGH",
                description: "Liqueo de agua",
                technicianId: "tech-1",
                technicianName: "Carlos",
                checklistTotal: 4,
                checklistCompleted: 2,
                photosCount: 3,
                hasDiagnosis: false,
                hasSolution: false,
                isSubticket: false,
                parentTicketNumber: null,
            };

            const listReply = buildTicketListReply(collab, [ticket]);
            expect(listReply.kind).toBe("list");
            if (listReply.kind === "list") {
                expect(listReply.sections[0].rows[0].id).toBe("ticket_select:t1");
            }

            const detailReply = buildTicketDetailReply(collab, ticket);
            expect(detailReply.kind).toBe("buttons");
            expect(detailReply.body).toContain("TK-2026-12-30-001");
            expect(detailReply.body).toContain("Villa 12");
            expect(detailReply.body).toContain("2/4 ítems");

            expect(buildUnauthorizedReply().body).toContain("no está autorizado");
        });

        it("clamps Meta interactive list sections to max 10 rows and Meta character limits", () => {
            const manyRows = Array.from({ length: 15 }, (_, idx) => ({
                id: `id_${idx}`,
                title: `Ticket muy largo numero 000000${idx}`,
                description: "D".repeat(120),
            }));

            const clamped = sanitizeWhatsappListSections([
                { title: "Sección con un título demasiado largo para Meta", rows: manyRows },
            ]);

            expect(clamped).toHaveLength(1);
            expect(clamped[0].title.length).toBeLessThanOrEqual(24);
            expect(clamped[0].rows).toHaveLength(10);
            expect(clamped[0].rows[0].title.length).toBeLessThanOrEqual(24);
            expect(clamped[0].rows[0].description?.length).toBeLessThanOrEqual(72);
        });
    });
});
