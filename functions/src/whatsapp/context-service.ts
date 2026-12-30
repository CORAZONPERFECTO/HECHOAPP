import {
    AuthorizedCollaborator,
    SanitizedProjectSummary,
    SanitizedTicketSummary,
} from "./types";

const ACTIVE_TICKET_STATUSES = new Set([
    "OPEN",
    "IN_PROGRESS",
    "WAITING_CLIENT",
    "WAITING_PARTS",
    "ABIERTO",
    "EN_PROCESO",
]);

const CLOSED_PROJECT_STATUSES = new Set(["COMPLETED", "CANCELLED", "CLOSED", "FINALIZADO", "CANCELADO"]);

export interface RawTicketRecord {
    id: string;
    ticketNumber?: string;
    number?: string;
    codigo?: string;
    clientName?: string;
    locationName?: string;
    specificLocation?: string;
    locationArea?: string;
    locationZone?: string;
    serviceType?: string;
    status?: string;
    priority?: string;
    description?: string;
    technicianId?: string | null;
    tecnicoAsignadoId?: string | null;
    technicianName?: string | null;
    checklist?: Array<{ checked?: boolean }>;
    photos?: unknown[];
    diagnosis?: string;
    solution?: string;
    isSubticket?: boolean;
    parentTicketNumber?: string | null;
    createdAt?: { seconds?: number } | Date | string;
    // Financial fields intentionally NOT mapped into SanitizedTicketSummary
    revenue?: number;
    profitMargin?: number;
    totalCost?: number;
    laborRate?: number;
}

export interface RawProjectRecord {
    id: string;
    name?: string;
    title?: string;
    clientName?: string;
    locationName?: string;
    status?: string;
    progress?: number;
    assignedTechnicianIds?: string[];
}

export interface ContextStore {
    getTicketsForTechnician(uid: string): Promise<RawTicketRecord[]>;
    getRecentTickets(limitCount: number): Promise<RawTicketRecord[]>;
    getTicketById(ticketId: string): Promise<RawTicketRecord | null>;
    getProjectsForTechnician(uid: string): Promise<RawProjectRecord[]>;
    getRecentProjects(limitCount: number): Promise<RawProjectRecord[]>;
}

export function normalizeSearchText(text: string | null | undefined): string {
    if (!text) return "";
    return text
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim();
}

export function isActiveTicketStatus(status: string | undefined): boolean {
    if (!status) return true;
    return ACTIVE_TICKET_STATUSES.has(status.trim().toUpperCase());
}

/**
 * Strips all financial, pricing, and internal billing fields before returning a ticket to WhatsApp.
 */
export function sanitizeTicket(raw: RawTicketRecord): SanitizedTicketSummary {
    const checklist = Array.isArray(raw.checklist) ? raw.checklist : [];
    const completed = checklist.filter((item) => item && item.checked === true).length;
    const photos = Array.isArray(raw.photos) ? raw.photos : [];

    return {
        id: raw.id,
        ticketNumber: String(raw.ticketNumber || raw.number || raw.codigo || raw.id.slice(0, 8)),
        clientName: String(raw.clientName || "Cliente sin nombre"),
        locationName: String(raw.locationName || "Ubicación no especificada"),
        specificLocation: raw.specificLocation ? String(raw.specificLocation) : null,
        locationArea: raw.locationArea ? String(raw.locationArea) : null,
        serviceType: String(raw.serviceType || "SERVICIO"),
        status: String(raw.status || "OPEN"),
        priority: String(raw.priority || "MEDIUM"),
        description: String(raw.description || "").trim(),
        technicianId: raw.technicianId || raw.tecnicoAsignadoId || null,
        technicianName: raw.technicianName || null,
        checklistTotal: checklist.length,
        checklistCompleted: completed,
        photosCount: photos.length,
        hasDiagnosis: Boolean(raw.diagnosis && raw.diagnosis.trim().length > 0),
        hasSolution: Boolean(raw.solution && raw.solution.trim().length > 0),
        isSubticket: Boolean(raw.isSubticket),
        parentTicketNumber: raw.parentTicketNumber || null,
    };
}

export function sanitizeProject(raw: RawProjectRecord): SanitizedProjectSummary {
    return {
        id: raw.id,
        name: String(raw.name || raw.title || `Proyecto ${raw.id.slice(0, 6)}`),
        clientName: String(raw.clientName || "Cliente"),
        locationName: String(raw.locationName || "Sin ubicación"),
        status: String(raw.status || "ACTIVE"),
        progressPercent: typeof raw.progress === "number" ? Math.round(raw.progress) : null,
    };
}

/**
 * Checks whether a ticket matches a villa, client, zone, or ticket number search query.
 */
export function matchesTicketQuery(ticket: SanitizedTicketSummary, queryText: string): boolean {
    const q = normalizeSearchText(queryText);
    if (!q) return true;
    const haystack = normalizeSearchText(
        [
            ticket.ticketNumber,
            ticket.clientName,
            ticket.locationName,
            ticket.specificLocation || "",
            ticket.locationArea || "",
            ticket.serviceType,
            ticket.description,
        ].join(" ")
    );
    return haystack.includes(q);
}

/**
 * Verifies if the collaborator is authorized to view a given ticket.
 */
export function canCollaboratorAccessTicket(
    collaborator: AuthorizedCollaborator,
    raw: RawTicketRecord
): boolean {
    if (collaborator.isManager) return true;
    return raw.technicianId === collaborator.uid || raw.tecnicoAsignadoId === collaborator.uid;
}

export function createFirestoreContextStore(db: FirebaseFirestore.Firestore): ContextStore {
    return {
        async getTicketsForTechnician(uid) {
            const [byTechId, byLegacyId] = await Promise.all([
                db.collection("tickets").where("technicianId", "==", uid).limit(50).get(),
                db.collection("tickets").where("tecnicoAsignadoId", "==", uid).limit(50).get(),
            ]);

            const merged = new Map<string, RawTicketRecord>();
            for (const snap of [byTechId, byLegacyId]) {
                for (const doc of snap.docs) {
                    merged.set(doc.id, { id: doc.id, ...(doc.data() as Omit<RawTicketRecord, "id">) });
                }
            }
            return Array.from(merged.values());
        },

        async getRecentTickets(limitCount) {
            const snap = await db
                .collection("tickets")
                .orderBy("createdAt", "desc")
                .limit(limitCount)
                .get();
            return snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<RawTicketRecord, "id">),
            }));
        },

        async getTicketById(ticketId) {
            const snap = await db.collection("tickets").doc(ticketId).get();
            if (!snap.exists) return null;
            return { id: snap.id, ...(snap.data() as Omit<RawTicketRecord, "id">) };
        },

        async getProjectsForTechnician(uid) {
            const snap = await db
                .collection("projects")
                .where("assignedTechnicianIds", "array-contains", uid)
                .limit(20)
                .get();
            return snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<RawProjectRecord, "id">),
            }));
        },

        async getRecentProjects(limitCount) {
            const snap = await db.collection("projects").limit(limitCount).get();
            return snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<RawProjectRecord, "id">),
            }));
        },
    };
}

/**
 * Returns active tickets authorized for this collaborator, optionally filtered by villa/client/number.
 */
export async function getAuthorizedTickets(
    store: ContextStore,
    collaborator: AuthorizedCollaborator,
    searchQuery?: string,
    maxResults: number = 10
): Promise<SanitizedTicketSummary[]> {
    const rawList = collaborator.isManager
        ? await store.getRecentTickets(100)
        : await store.getTicketsForTechnician(collaborator.uid);

    const activeSanitized = rawList
        .filter((t) => canCollaboratorAccessTicket(collaborator, t))
        .filter((t) => isActiveTicketStatus(t.status))
        .map(sanitizeTicket);

    const filtered = searchQuery
        ? activeSanitized.filter((t) => matchesTicketQuery(t, searchQuery))
        : activeSanitized;

    return filtered.slice(0, maxResults);
}

/**
 * Returns a single ticket only if the collaborator has permission to access it.
 */
export async function getAuthorizedTicketDetail(
    store: ContextStore,
    collaborator: AuthorizedCollaborator,
    ticketId: string
): Promise<{ allowed: boolean; ticket: SanitizedTicketSummary | null }> {
    const raw = await store.getTicketById(ticketId);
    if (!raw) return { allowed: true, ticket: null };
    if (!canCollaboratorAccessTicket(collaborator, raw)) {
        return { allowed: false, ticket: null };
    }
    return { allowed: true, ticket: sanitizeTicket(raw) };
}

/**
 * Returns active projects authorized for this collaborator.
 */
export async function getAuthorizedProjects(
    store: ContextStore,
    collaborator: AuthorizedCollaborator,
    maxResults: number = 10
): Promise<SanitizedProjectSummary[]> {
    const rawList = collaborator.isManager
        ? await store.getRecentProjects(30)
        : await store.getProjectsForTechnician(collaborator.uid);

    return rawList
        .filter((p) => !p.status || !CLOSED_PROJECT_STATUSES.has(p.status.trim().toUpperCase()))
        .map(sanitizeProject)
        .slice(0, maxResults);
}
