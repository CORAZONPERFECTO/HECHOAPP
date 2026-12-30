import {
    AuthorizedCollaborator,
    SanitizedProjectSummary,
    SanitizedTicketSummary,
    WhatsappInboxDocument,
    WhatsappListSection,
    WhatsappReplyButton,
} from "./types";

export interface Phase1ReplyPayload {
    body: string;
    buttons: WhatsappReplyButton[];
}

export type OutboundReply =
    | { kind: "text"; body: string }
    | { kind: "buttons"; body: string; buttons: WhatsappReplyButton[]; footer?: string }
    | {
        kind: "list";
        header?: string;
        body: string;
        footer?: string;
        buttonText: string;
        sections: WhatsappListSection[];
    };

export type Phase2Intent =
    | { type: "LIST_TICKETS" }
    | { type: "LIST_PROJECTS" }
    | { type: "SEARCH_TICKETS"; query: string }
    | { type: "SELECT_TICKET"; ticketId: string }
    | { type: "HELP" };

const ROLE_LABELS: Record<string, string> = {
    ADMIN: "Administrador",
    GERENTE: "Gerente",
    GERENTE_TICKETS: "Gerente de Tickets",
    SUPERVISOR: "Supervisor",
    TECNICO: "Técnico",
    CONTRATISTA: "Contratista",
};

const STATUS_LABELS: Record<string, string> = {
    OPEN: "Pendiente",
    IN_PROGRESS: "En ejecución",
    WAITING_CLIENT: "Esperando cliente",
    WAITING_PARTS: "Esperando repuestos",
    COMPLETED: "Completado",
    CANCELLED: "Cancelado",
};

/**
 * Pure reply builder kept from Phase 1 for backwards compatibility and tests.
 */
export function buildPhase1Reply(
    doc: Pick<WhatsappInboxDocument, "type" | "text" | "interactiveReplyId" | "contactName">
): Phase1ReplyPayload {
    const greetingName = doc.contactName ? ` ${doc.contactName}` : "";

    if (doc.interactiveReplyId === "phase1_status") {
        return {
            body:
                `✅ *HECHO App — Conectividad Activa (Fase 1)*\n\n` +
                `• Webhook verificado con firma HMAC-SHA256\n` +
                `• Protección anti-duplicados (wamid) activa\n` +
                `• Motor asíncrono en Firebase Functions v2 operativo\n\n` +
                `Próxima etapa: Fase 2 (identificación de técnicos y consulta de tickets asignados).`,
            buttons: [{ id: "phase1_help", title: "Ver ayuda" }],
        };
    }

    if (doc.interactiveReplyId === "phase1_help") {
        return {
            body:
                `ℹ️ *Modo Prueba — Fase 1*\n\n` +
                `En esta fase estamos validando la conexión oficial entre WhatsApp Business y HECHO App.\n` +
                `Todavía no se modifican tickets ni registros de producción.\n\n` +
                `Envía cualquier texto o toca un botón para comprobar la respuesta.`,
            buttons: [{ id: "phase1_status", title: "Probar estado" }],
        };
    }

    const receivedSummary =
        doc.type === "text" && doc.text
            ? `Mensaje recibido: "${doc.text.slice(0, 120)}"`
            : `Mensaje tipo *${doc.type}* recibido correctamente.`;

    return {
        body:
            `👋 Hola${greetingName}, conexión confirmada con *HECHO App (Fase 1)*.\n\n` +
            `${receivedSummary}\n\n` +
            `Selecciona una opción para probar los botones interactivos:`,
        buttons: [
            { id: "phase1_status", title: "Probar estado" },
            { id: "phase1_help", title: "Ver ayuda" },
        ],
    };
}

/**
 * Deterministic intent parser for Phase 2 (zero AI cost).
 */
export function parsePhase2Intent(
    doc: Pick<WhatsappInboxDocument, "text" | "interactiveReplyId">
): Phase2Intent {
    const replyId = (doc.interactiveReplyId || "").trim();
    if (replyId.startsWith("ticket_select:")) {
        return { type: "SELECT_TICKET", ticketId: replyId.slice("ticket_select:".length) };
    }
    if (replyId === "menu_tickets") return { type: "LIST_TICKETS" };
    if (replyId === "menu_projects") return { type: "LIST_PROJECTS" };
    if (replyId === "menu_help") return { type: "HELP" };

    const rawText = (doc.text || "").trim();
    const lower = rawText
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");

    const searchMatch = rawText.match(/^(?:buscar|busca|villa|cliente)\s+(.+)$/i);
    if (searchMatch && searchMatch[1]?.trim()) {
        return { type: "SEARCH_TICKETS", query: searchMatch[1].trim() };
    }

    if (/^(proyecto|proyectos|obras?)$/.test(lower)) {
        return { type: "LIST_PROJECTS" };
    }

    if (/^(ayuda|help|comandos|\?)$/.test(lower)) {
        return { type: "HELP" };
    }

    // Default for greetings ("hola", "tickets", "mis ordenes", etc.)
    return { type: "LIST_TICKETS" };
}

export function buildUnauthorizedReply(): OutboundReply {
    return {
        kind: "text",
        body:
            `🔒 Este número no está autorizado para operar en *HECHO App*.\n\n` +
            `Si eres colaborador de HECHO SRL, solicita a tu supervisor verificar tu teléfono y estado activo en el sistema.`,
    };
}

export function buildTicketListReply(
    collaborator: AuthorizedCollaborator,
    tickets: SanitizedTicketSummary[],
    searchQuery?: string
): OutboundReply {
    const roleLabel = ROLE_LABELS[collaborator.role] || collaborator.role;
    const headerScope = searchQuery
        ? `Búsqueda: "${searchQuery}"`
        : collaborator.isManager
            ? "Órdenes activas (Gerencia)"
            : "Tus órdenes asignadas";

    if (tickets.length === 0) {
        const emptyMsg = searchQuery
            ? `No encontré órdenes activas para *"${searchQuery}"*.`
            : collaborator.isManager
                ? `No hay órdenes activas registradas en este momento.`
                : `No tienes órdenes activas asignadas en este momento.`;

        return {
            kind: "buttons",
            body: `👋 Hola *${collaborator.name}* (${roleLabel}).\n\n${emptyMsg}`,
            buttons: [
                { id: "menu_tickets", title: "Ver órdenes" },
                { id: "menu_projects", title: "Ver proyectos" },
                { id: "menu_help", title: "Ayuda" },
            ],
            footer: "HECHO App • Fase 2",
        };
    }

    const rows = tickets.slice(0, 10).map((t) => {
        const villaPart = t.specificLocation || t.locationName;
        const statusLabel = STATUS_LABELS[t.status] || t.status;
        return {
            id: `ticket_select:${t.id}`,
            title: t.ticketNumber.slice(0, 24),
            description: `${t.clientName} • ${villaPart} (${statusLabel})`.slice(0, 72),
        };
    });

    const hintLine = collaborator.isManager
        ? `\n💡 También puedes escribir: *buscar Villa 12* o *buscar <cliente>*.`
        : `\nToca el botón inferior para elegir una orden y ver su detalle.`;

    return {
        kind: "list",
        header: headerScope,
        body:
            `👋 Hola *${collaborator.name}* (${roleLabel}).\n` +
            `Tienes *${tickets.length}* ${tickets.length === 1 ? "orden activa" : "órdenes activas"} disponible(s).${hintLine}`,
        footer: "HECHO App • Identificación verificada",
        buttonText: "Seleccionar orden",
        sections: [
            {
                title: searchQuery ? "Resultados encontrados" : "Órdenes activas",
                rows,
            },
        ],
    };
}

export function buildTicketDetailReply(
    collaborator: AuthorizedCollaborator,
    ticket: SanitizedTicketSummary
): OutboundReply {
    const statusLabel = STATUS_LABELS[ticket.status] || ticket.status;
    const locationLine = [ticket.locationName, ticket.specificLocation, ticket.locationArea]
        .filter(Boolean)
        .join(" • ");

    const checklistLine =
        ticket.checklistTotal > 0
            ? `${ticket.checklistCompleted}/${ticket.checklistTotal} ítems completados`
            : "Sin checklist cargado";

    const lines = [
        `📋 *Orden ${ticket.ticketNumber}*${ticket.isSubticket && ticket.parentTicketNumber ? ` (Subticket de ${ticket.parentTicketNumber})` : ""}`,
        `• *Cliente:* ${ticket.clientName}`,
        `• *Ubicación / Villa:* ${locationLine || "No especificada"}`,
        `• *Servicio:* ${ticket.serviceType}`,
        `• *Estado:* ${statusLabel} (${ticket.priority})`,
        ...(collaborator.isManager && ticket.technicianName ? [`• *Técnico:* ${ticket.technicianName}`] : []),
        `• *Checklist:* ${checklistLine}`,
        `• *Fotos registradas:* ${ticket.photosCount}`,
        `• *Diagnóstico:* ${ticket.hasDiagnosis ? "Registrado" : "Pendiente"}`,
        ...(ticket.description ? [`\n📝 *Descripción:* ${ticket.description.slice(0, 240)}`] : []),
        `\n_(En Fase 3 podrás reportar avance por texto/voz directamente sobre esta orden.)_`,
    ];

    return {
        kind: "buttons",
        body: lines.join("\n"),
        buttons: [
            { id: "menu_tickets", title: "Mis órdenes" },
            { id: "menu_projects", title: "Mis proyectos" },
            { id: "menu_help", title: "Ayuda" },
        ],
        footer: "HECHO App • Solo lectura (Fase 2)",
    };
}

export function buildProjectListReply(
    collaborator: AuthorizedCollaborator,
    projects: SanitizedProjectSummary[]
): OutboundReply {
    if (projects.length === 0) {
        return {
            kind: "buttons",
            body: `📁 *${collaborator.name}*, no tienes proyectos activos asignados en este momento.`,
            buttons: [
                { id: "menu_tickets", title: "Ver órdenes" },
                { id: "menu_help", title: "Ayuda" },
            ],
            footer: "HECHO App • Fase 2",
        };
    }

    const lines = projects.slice(0, 10).map((p, idx) => {
        const pct = p.progressPercent !== null ? ` (${p.progressPercent}%)` : "";
        return `${idx + 1}. *${p.name}* — ${p.clientName} / ${p.locationName}${pct}`;
    });

    return {
        kind: "buttons",
        body: `🏗️ *Proyectos activos (${projects.length}):*\n\n${lines.join("\n")}`,
        buttons: [
            { id: "menu_tickets", title: "Ver órdenes" },
            { id: "menu_help", title: "Ayuda" },
        ],
        footer: "HECHO App • Fase 2",
    };
}

export function buildHelpReply(collaborator: AuthorizedCollaborator): OutboundReply {
    const roleLabel = ROLE_LABELS[collaborator.role] || collaborator.role;
    const managerTip = collaborator.isManager
        ? `• *buscar <villa o cliente>* — filtra órdenes por villa, zona, cliente o número\n`
        : `• *buscar <texto>* — filtra entre tus órdenes asignadas\n`;

    return {
        kind: "buttons",
        body:
            `ℹ️ *HECHO App por WhatsApp — Ayuda (Fase 2)*\n` +
            `Usuario verificado: *${collaborator.name}* (${roleLabel})\n\n` +
            `Comandos disponibles:\n` +
            `• *tickets* — ver tus órdenes activas\n` +
            `• *proyectos* — ver tus proyectos activos\n` +
            managerTip +
            `• *ayuda* — mostrar este menú`,
        buttons: [
            { id: "menu_tickets", title: "Ver órdenes" },
            { id: "menu_projects", title: "Ver proyectos" },
        ],
        footer: "HECHO SRL • Fase 2",
    };
}
