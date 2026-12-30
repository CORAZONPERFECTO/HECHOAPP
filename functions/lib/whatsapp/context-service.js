"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeSearchText = normalizeSearchText;
exports.isActiveTicketStatus = isActiveTicketStatus;
exports.sanitizeTicket = sanitizeTicket;
exports.sanitizeProject = sanitizeProject;
exports.matchesTicketQuery = matchesTicketQuery;
exports.canCollaboratorAccessTicket = canCollaboratorAccessTicket;
exports.createFirestoreContextStore = createFirestoreContextStore;
exports.getAuthorizedTickets = getAuthorizedTickets;
exports.getAuthorizedTicketDetail = getAuthorizedTicketDetail;
exports.getAuthorizedProjects = getAuthorizedProjects;
const ACTIVE_TICKET_STATUSES = new Set([
    "OPEN",
    "IN_PROGRESS",
    "WAITING_CLIENT",
    "WAITING_PARTS",
    "ABIERTO",
    "EN_PROCESO",
]);
const CLOSED_PROJECT_STATUSES = new Set(["COMPLETED", "CANCELLED", "CLOSED", "FINALIZADO", "CANCELADO"]);
function normalizeSearchText(text) {
    if (!text)
        return "";
    return text
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim();
}
function isActiveTicketStatus(status) {
    if (!status)
        return true;
    return ACTIVE_TICKET_STATUSES.has(status.trim().toUpperCase());
}
/**
 * Strips all financial, pricing, and internal billing fields before returning a ticket to WhatsApp.
 */
function sanitizeTicket(raw) {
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
function sanitizeProject(raw) {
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
function matchesTicketQuery(ticket, queryText) {
    const q = normalizeSearchText(queryText);
    if (!q)
        return true;
    const haystack = normalizeSearchText([
        ticket.ticketNumber,
        ticket.clientName,
        ticket.locationName,
        ticket.specificLocation || "",
        ticket.locationArea || "",
        ticket.serviceType,
        ticket.description,
    ].join(" "));
    return haystack.includes(q);
}
/**
 * Verifies if the collaborator is authorized to view a given ticket.
 */
function canCollaboratorAccessTicket(collaborator, raw) {
    if (collaborator.isManager)
        return true;
    return raw.technicianId === collaborator.uid || raw.tecnicoAsignadoId === collaborator.uid;
}
function createFirestoreContextStore(db) {
    return {
        async getTicketsForTechnician(uid) {
            const [byTechId, byLegacyId] = await Promise.all([
                db.collection("tickets").where("technicianId", "==", uid).limit(50).get(),
                db.collection("tickets").where("tecnicoAsignadoId", "==", uid).limit(50).get(),
            ]);
            const merged = new Map();
            for (const snap of [byTechId, byLegacyId]) {
                for (const doc of snap.docs) {
                    merged.set(doc.id, { id: doc.id, ...doc.data() });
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
                ...d.data(),
            }));
        },
        async getTicketById(ticketId) {
            const snap = await db.collection("tickets").doc(ticketId).get();
            if (!snap.exists)
                return null;
            return { id: snap.id, ...snap.data() };
        },
        async getProjectsForTechnician(uid) {
            const snap = await db
                .collection("projects")
                .where("assignedTechnicianIds", "array-contains", uid)
                .limit(20)
                .get();
            return snap.docs.map((d) => ({
                id: d.id,
                ...d.data(),
            }));
        },
        async getRecentProjects(limitCount) {
            const snap = await db.collection("projects").limit(limitCount).get();
            return snap.docs.map((d) => ({
                id: d.id,
                ...d.data(),
            }));
        },
    };
}
/**
 * Returns active tickets authorized for this collaborator, optionally filtered by villa/client/number.
 */
async function getAuthorizedTickets(store, collaborator, searchQuery, maxResults = 10) {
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
async function getAuthorizedTicketDetail(store, collaborator, ticketId) {
    const raw = await store.getTicketById(ticketId);
    if (!raw)
        return { allowed: true, ticket: null };
    if (!canCollaboratorAccessTicket(collaborator, raw)) {
        return { allowed: false, ticket: null };
    }
    return { allowed: true, ticket: sanitizeTicket(raw) };
}
/**
 * Returns active projects authorized for this collaborator.
 */
async function getAuthorizedProjects(store, collaborator, maxResults = 10) {
    const rawList = collaborator.isManager
        ? await store.getRecentProjects(30)
        : await store.getProjectsForTechnician(collaborator.uid);
    return rawList
        .filter((p) => !p.status || !CLOSED_PROJECT_STATUSES.has(p.status.trim().toUpperCase()))
        .map(sanitizeProject)
        .slice(0, maxResults);
}
//# sourceMappingURL=context-service.js.map