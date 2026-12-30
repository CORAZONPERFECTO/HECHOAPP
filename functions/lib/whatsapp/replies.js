"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildPhase1Reply = buildPhase1Reply;
exports.parsePhase2Intent = parsePhase2Intent;
exports.parsePhase3Intent = parsePhase3Intent;
exports.buildUnauthorizedReply = buildUnauthorizedReply;
exports.buildTicketListReply = buildTicketListReply;
exports.buildTicketDetailReply = buildTicketDetailReply;
exports.buildProjectListReply = buildProjectListReply;
exports.buildHelpReply = buildHelpReply;
exports.buildDisambiguationReply = buildDisambiguationReply;
exports.buildNoMatchDraftModeReply = buildNoMatchDraftModeReply;
exports.buildGuidedQuestionReply = buildGuidedQuestionReply;
exports.buildDraftSummaryReply = buildDraftSummaryReply;
exports.buildDraftReadyReply = buildDraftReadyReply;
exports.buildDraftCommittedReply = buildDraftCommittedReply;
exports.buildOpenDraftsListReply = buildOpenDraftsListReply;
exports.buildBudgetExceededReply = buildBudgetExceededReply;
const draft_schema_1 = require("./draft-schema");
const ROLE_LABELS = {
    ADMIN: "Administrador",
    GERENTE: "Gerente",
    GERENTE_TICKETS: "Gerente de Tickets",
    SUPERVISOR: "Supervisor",
    TECNICO: "Técnico",
    CONTRATISTA: "Contratista",
};
const STATUS_LABELS = {
    OPEN: "Pendiente",
    IN_PROGRESS: "En ejecución",
    WAITING_CLIENT: "Esperando cliente",
    WAITING_PARTS: "Esperando repuestos",
    COMPLETED: "Completado",
    CANCELLED: "Cancelado",
};
const DRAFT_MODE_LABELS = {
    EXISTING_TICKET: "Reporte de orden",
    SUBTICKET_DRAFT: "Subticket (servicio adicional)",
    NEW_TICKET_DRAFT: "Borrador de ticket nuevo",
};
/**
 * Pure reply builder kept from Phase 1 for backwards compatibility and tests.
 */
function buildPhase1Reply(doc) {
    const greetingName = doc.contactName ? ` ${doc.contactName}` : "";
    if (doc.interactiveReplyId === "phase1_status") {
        return {
            body: `✅ *HECHO App — Conectividad Activa (Fase 1)*\n\n` +
                `• Webhook verificado con firma HMAC-SHA256\n` +
                `• Protección anti-duplicados (wamid) activa\n` +
                `• Motor asíncrono en Firebase Functions v2 operativo\n\n` +
                `Próxima etapa: Fase 2 (identificación de técnicos y consulta de tickets asignados).`,
            buttons: [{ id: "phase1_help", title: "Ver ayuda" }],
        };
    }
    if (doc.interactiveReplyId === "phase1_help") {
        return {
            body: `ℹ️ *Modo Prueba — Fase 1*\n\n` +
                `En esta fase estamos validando la conexión oficial entre WhatsApp Business y HECHO App.\n` +
                `Todavía no se modifican tickets ni registros de producción.\n\n` +
                `Envía cualquier texto o toca un botón para comprobar la respuesta.`,
            buttons: [{ id: "phase1_status", title: "Probar estado" }],
        };
    }
    const receivedSummary = doc.type === "text" && doc.text
        ? `Mensaje recibido: "${doc.text.slice(0, 120)}"`
        : `Mensaje tipo *${doc.type}* recibido correctamente.`;
    return {
        body: `👋 Hola${greetingName}, conexión confirmada con *HECHO App (Fase 1)*.\n\n` +
            `${receivedSummary}\n\n` +
            `Selecciona una opción para probar los botones interactivos:`,
        buttons: [
            { id: "phase1_status", title: "Probar estado" },
            { id: "phase1_help", title: "Ver ayuda" },
        ],
    };
}
function normalizeCommandText(raw) {
    return raw
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
}
/**
 * Deterministic intent parser kept from Phase 2 for backwards compatibility and unit tests.
 */
function parsePhase2Intent(doc) {
    const replyId = (doc.interactiveReplyId || "").trim();
    if (replyId.startsWith("ticket_select:")) {
        return { type: "SELECT_TICKET", ticketId: replyId.slice("ticket_select:".length) };
    }
    if (replyId === "menu_tickets")
        return { type: "LIST_TICKETS" };
    if (replyId === "menu_projects")
        return { type: "LIST_PROJECTS" };
    if (replyId === "menu_help")
        return { type: "HELP" };
    const rawText = (doc.text || "").trim();
    const lower = normalizeCommandText(rawText);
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
    return { type: "LIST_TICKETS" };
}
/**
 * Phase 3 intent parser: routes deterministic commands and interactive callbacks at $0 AI cost,
 * and forwards natural-language operational messages to `FREE_TEXT_REPORT`.
 */
function parsePhase3Intent(doc) {
    const replyId = (doc.interactiveReplyId || "").trim();
    if (replyId) {
        if (replyId.startsWith("ticket_select:")) {
            return { type: "SELECT_TICKET", ticketId: replyId.slice("ticket_select:".length) };
        }
        if (replyId.startsWith("draft_start_report:")) {
            return { type: "START_TICKET_REPORT", ticketId: replyId.slice("draft_start_report:".length) };
        }
        if (replyId.startsWith("disambig_ticket:")) {
            return { type: "DISAMBIGUATE_PICK_TICKET", ticketId: replyId.slice("disambig_ticket:".length) };
        }
        if (replyId.startsWith("draft_resume:")) {
            return { type: "RESUME_DRAFT", draftKey: replyId.slice("draft_resume:".length) };
        }
        if (replyId === "menu_tickets")
            return { type: "LIST_TICKETS" };
        if (replyId === "menu_projects")
            return { type: "LIST_PROJECTS" };
        if (replyId === "menu_drafts")
            return { type: "LIST_DRAFTS" };
        if (replyId === "menu_help")
            return { type: "HELP" };
        if (replyId === "draft_pause")
            return { type: "PAUSE_DRAFT" };
        if (replyId === "draft_cancel")
            return { type: "CANCEL_DRAFT" };
        if (replyId === "draft_confirm")
            return { type: "CONFIRM_DRAFT" };
        if (replyId === "draft_correct")
            return { type: "CORRECT_DRAFT" };
        if (replyId === "draft_no_materials")
            return { type: "QUICK_NO_MATERIALS" };
        if (replyId === "draft_no_pending")
            return { type: "QUICK_NO_PENDING" };
        if (replyId === "draft_mode_subticket")
            return { type: "START_SUBTICKET_DRAFT" };
        if (replyId === "draft_mode_new")
            return { type: "START_NEW_TICKET_DRAFT" };
    }
    const rawText = (doc.text || "").trim();
    if (!rawText) {
        if (doc.type !== "text" && doc.type !== "interactive") {
            return { type: "UNSUPPORTED_MEDIA", mediaType: doc.type };
        }
        return { type: "LIST_TICKETS" };
    }
    const lower = normalizeCommandText(rawText);
    const searchMatch = rawText.match(/^(?:buscar|busca)\s+(.+)$/i);
    if (searchMatch && searchMatch[1]?.trim()) {
        return { type: "SEARCH_TICKETS", query: searchMatch[1].trim() };
    }
    if (/^(tickets?|ordenes|mis\s+ordenes|mis\s+tickets|menu)$/.test(lower)) {
        return { type: "LIST_TICKETS" };
    }
    if (/^(hola|buenas|buenos\s+dias|buenas\s+tardes|buenas\s+noches|saludos)[!.\s]*$/.test(lower)) {
        return { type: "LIST_TICKETS" };
    }
    if (/^(proyecto|proyectos|obras?)$/.test(lower)) {
        return { type: "LIST_PROJECTS" };
    }
    if (/^(borradores|mis\s+borradores|retomar)$/.test(lower)) {
        return { type: "LIST_DRAFTS" };
    }
    if (/^(pausar|pausa)$/.test(lower)) {
        return { type: "PAUSE_DRAFT" };
    }
    if (/^(cancelar|descartar)$/.test(lower)) {
        return { type: "CANCEL_DRAFT" };
    }
    if (/^(confirmar|confirmo)$/.test(lower)) {
        return { type: "CONFIRM_DRAFT" };
    }
    if (/^(corregir|editar)$/.test(lower)) {
        return { type: "CORRECT_DRAFT" };
    }
    if (/^(ayuda|help|comandos|\?)$/.test(lower)) {
        return { type: "HELP" };
    }
    return { type: "FREE_TEXT_REPORT", text: rawText };
}
function buildUnauthorizedReply() {
    return {
        kind: "text",
        body: `🔒 Este número no está autorizado para operar en *HECHO App*.\n\n` +
            `Si eres colaborador de HECHO SRL, solicita a tu supervisor verificar tu teléfono y estado activo en el sistema.`,
    };
}
function buildTicketListReply(collaborator, tickets, searchQuery) {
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
                { id: "menu_drafts", title: "Mis borradores" },
                { id: "menu_projects", title: "Ver proyectos" },
                { id: "menu_help", title: "Ayuda" },
            ],
            footer: "HECHO App • Fase 3",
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
        ? `\n💡 Escribe *buscar Villa 12* o cuéntame un reporte directo en lenguaje natural.`
        : `\n💡 Elige una orden o escríbeme directo qué trabajo realizaste (ej: "Estoy en Apto B301, limpié drenaje").`;
    return {
        kind: "list",
        header: headerScope,
        body: `👋 Hola *${collaborator.name}* (${roleLabel}).\n` +
            `Tienes *${tickets.length}* ${tickets.length === 1 ? "orden activa" : "órdenes activas"} disponible(s).${hintLine}`,
        footer: "HECHO App • Asistente Operativo",
        buttonText: "Seleccionar orden",
        sections: [
            {
                title: searchQuery ? "Resultados encontrados" : "Órdenes activas",
                rows,
            },
        ],
    };
}
function buildTicketDetailReply(collaborator, ticket) {
    const statusLabel = STATUS_LABELS[ticket.status] || ticket.status;
    const locationLine = [ticket.locationName, ticket.specificLocation, ticket.locationArea]
        .filter(Boolean)
        .join(" • ");
    const checklistLine = ticket.checklistTotal > 0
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
        `\nToca *Reportar avance* para iniciar el informe guiado sobre esta orden.`,
    ];
    return {
        kind: "buttons",
        body: lines.join("\n"),
        buttons: [
            { id: `draft_start_report:${ticket.id}`, title: "Reportar avance" },
            { id: "menu_tickets", title: "Mis órdenes" },
            { id: "menu_help", title: "Ayuda" },
        ],
        footer: "HECHO App • Fase 3",
    };
}
function buildProjectListReply(collaborator, projects) {
    if (projects.length === 0) {
        return {
            kind: "buttons",
            body: `📁 *${collaborator.name}*, no tienes proyectos activos asignados en este momento.`,
            buttons: [
                { id: "menu_tickets", title: "Ver órdenes" },
                { id: "menu_drafts", title: "Mis borradores" },
                { id: "menu_help", title: "Ayuda" },
            ],
            footer: "HECHO App • Fase 3",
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
            { id: "menu_drafts", title: "Mis borradores" },
            { id: "menu_help", title: "Ayuda" },
        ],
        footer: "HECHO App • Fase 3",
    };
}
function buildHelpReply(collaborator, openDraftsCount = 0) {
    const roleLabel = ROLE_LABELS[collaborator.role] || collaborator.role;
    const managerTip = collaborator.isManager
        ? `• *buscar <villa o cliente>* — filtra órdenes por villa, zona, cliente o número\n`
        : `• *buscar <texto>* — filtra entre tus órdenes asignadas\n`;
    const draftsLine = openDraftsCount > 0
        ? `\n📌 Tienes *${openDraftsCount}* borrador(es) abierto(s). Escribe *borradores* para retomar.`
        : "";
    return {
        kind: "buttons",
        body: `ℹ️ *HECHO App por WhatsApp — Ayuda (Fase 3)*\n` +
            `Usuario verificado: *${collaborator.name}* (${roleLabel})\n\n` +
            `Comandos rápidos:\n` +
            `• *tickets* — ver tus órdenes activas\n` +
            `• *proyectos* — ver tus proyectos activos\n` +
            managerTip +
            `• *borradores* — ver o retomar informes pausados\n` +
            `• *pausar* / *cancelar* — gestionar el borrador actual\n\n` +
            `💬 *Reporte libre:* Escribe directamente lo que hiciste en campo (ej. "Estoy en Apto B301, limpié drenaje tapado") y te guiaré solo con lo que falte.${draftsLine}`,
        buttons: [
            { id: "menu_tickets", title: "Ver órdenes" },
            { id: "menu_drafts", title: "Mis borradores" },
            { id: "menu_projects", title: "Ver proyectos" },
        ],
        footer: "HECHO SRL • Fase 3",
    };
}
// --- Phase 3 Conversational & Multi-Ticket Reply Builders ---
function formatDraftHeader(draft) {
    if (draft.mode === "EXISTING_TICKET" && draft.ticketNumber) {
        return `📋 *${draft.ticketNumber}*${draft.locationLabel ? ` (${draft.locationLabel})` : ""}`;
    }
    if (draft.mode === "SUBTICKET_DRAFT") {
        return `➕ *Subticket adicional*${draft.parentTicketNumber ? ` (de ${draft.parentTicketNumber})` : ""}`;
    }
    return `📝 *Borrador de ticket nuevo*`;
}
function formatMaterialsValue(val) {
    return val === "NINGUNO" ? "Ninguno" : val.join(", ");
}
function formatPendingValue(val) {
    if (!val.hasPending)
        return "Sin trabajos pendientes";
    return val.details ? `Sí — ${val.details}` : "Sí (detalles pendientes)";
}
function provenanceTag(provenance) {
    if (provenance === "INFERRED")
        return " _(inferido — confirmar)_";
    if (provenance === "EXISTING")
        return " _(en orden)_";
    return "";
}
function buildDisambiguationReply(collaborator, candidates) {
    const rows = candidates.slice(0, 10).map((t) => ({
        id: `disambig_ticket:${t.id}`,
        title: t.ticketNumber.slice(0, 24),
        description: `${t.clientName} • ${t.specificLocation || t.locationName}`.slice(0, 72),
    }));
    return {
        kind: "list",
        header: "¿A cuál orden corresponde?",
        body: `Encontré *${candidates.length}* órdenes activas que coinciden con tu mensaje, *${collaborator.name}*.\n\n` +
            `Selecciona la orden correcta para guardar tu reporte sin mezclar datos:`,
        footer: "HECHO App • Selección de orden",
        buttonText: "Elegir orden",
        sections: [{ title: "Órdenes coincidentes", rows }],
    };
}
function buildNoMatchDraftModeReply(collaborator, hasActiveTickets) {
    const body = hasActiveTickets
        ? `🤔 *${collaborator.name}*, no identifiqué a cuál orden activa corresponde tu reporte.\n\n` +
            `¿Cómo deseas registrarlo?`
        : `🤔 *${collaborator.name}*, no tienes órdenes activas coincidentes para ese reporte.\n\n` +
            `Puedes crear un *Borrador nuevo* para validación de gerencia o un *Servicio adicional*:`;
    return {
        kind: "buttons",
        body,
        buttons: [
            { id: "draft_mode_subticket", title: "Servicio extra" },
            { id: "draft_mode_new", title: "Borrador nuevo" },
            { id: "menu_tickets", title: "Elegir orden" },
        ],
        footer: "HECHO App • Fase 3",
    };
}
function buildGuidedQuestionReply(draft, options) {
    const nextField = draft.missingFields[0];
    const capturedLines = [];
    if (draft.fields.clientOrLocationRef) {
        capturedLines.push(`• *Ubicación:* ${draft.fields.clientOrLocationRef.value}${provenanceTag(draft.fields.clientOrLocationRef.provenance)}`);
    }
    if (draft.fields.equipmentRef) {
        capturedLines.push(`• *Equipo:* ${draft.fields.equipmentRef.value}${provenanceTag(draft.fields.equipmentRef.provenance)}`);
    }
    if (draft.fields.reportedFault) {
        capturedLines.push(`• *Falla:* ${draft.fields.reportedFault.value}${provenanceTag(draft.fields.reportedFault.provenance)}`);
    }
    if (draft.fields.technicalDiagnosis) {
        capturedLines.push(`• *Diagnóstico:* ${draft.fields.technicalDiagnosis.value}${provenanceTag(draft.fields.technicalDiagnosis.provenance)}`);
    }
    if (draft.fields.workPerformed) {
        capturedLines.push(`• *Trabajo:* ${draft.fields.workPerformed.value}${provenanceTag(draft.fields.workPerformed.provenance)}`);
    }
    if (draft.fields.materialsUsed) {
        capturedLines.push(`• *Materiales:* ${formatMaterialsValue(draft.fields.materialsUsed.value)}`);
    }
    if (draft.fields.testsPerformed) {
        capturedLines.push(`• *Pruebas:* ${draft.fields.testsPerformed.value}`);
    }
    if (draft.fields.pendingWork) {
        capturedLines.push(`• *Pendientes:* ${formatPendingValue(draft.fields.pendingWork.value)}`);
    }
    const pauseNotice = options?.autoPausedLabel
        ? `⏸️ Pausé tu borrador anterior (${options.autoPausedLabel}) sin perder datos.\n\n`
        : "";
    const prefix = options?.prefixNote ? `${options.prefixNote}\n\n` : "";
    const capturedBlock = capturedLines.length > 0
        ? `*Datos capturados hasta ahora:*\n${capturedLines.join("\n")}\n\n`
        : "";
    const remainingCount = draft.missingFields.length;
    const questionText = nextField
        ? options?.suggestedQuestion || draft_schema_1.FIELD_QUESTIONS_ES[nextField]
        : "Todos los campos obligatorios están completos.";
    const body = `${pauseNotice}${prefix}${formatDraftHeader(draft)}\n` +
        `${capturedBlock}` +
        `❓ *Faltan ${remainingCount} dato(s):*\n${questionText}`;
    const buttons = [];
    if (nextField === "materialsUsed") {
        buttons.push({ id: "draft_no_materials", title: "Sin materiales" });
    }
    else if (nextField === "pendingWork") {
        buttons.push({ id: "draft_no_pending", title: "Sin pendientes" });
    }
    buttons.push({ id: "draft_pause", title: "Pausar borrador" });
    if (buttons.length < 3) {
        buttons.push({ id: "menu_drafts", title: "Mis borradores" });
    }
    return {
        kind: "buttons",
        body,
        buttons: buttons.slice(0, 3),
        footer: `Falta: ${nextField ? draft_schema_1.FIELD_LABELS_ES[nextField] : "Confirmación"}`.slice(0, 60),
    };
}
function buildDraftSummaryReply(draft, autoPausedLabel) {
    const f = draft.fields;
    const lines = [
        ...(autoPausedLabel ? [`⏸️ Pausé tu borrador anterior (${autoPausedLabel}) sin perder datos.\n`] : []),
        `✅ *Resumen del informe — ${DRAFT_MODE_LABELS[draft.mode]}*`,
        formatDraftHeader(draft),
        "",
        ...(f.clientOrLocationRef
            ? [`• *Cliente/Ubicación:* ${f.clientOrLocationRef.value}${provenanceTag(f.clientOrLocationRef.provenance)}`]
            : []),
        `• *Equipo:* ${f.equipmentRef?.value || "—"}${f.equipmentRef ? provenanceTag(f.equipmentRef.provenance) : ""}`,
        `• *Falla reportada:* ${f.reportedFault?.value || "—"}${f.reportedFault ? provenanceTag(f.reportedFault.provenance) : ""}`,
        `• *Diagnóstico:* ${f.technicalDiagnosis?.value || "—"}${f.technicalDiagnosis ? provenanceTag(f.technicalDiagnosis.provenance) : ""}`,
        `• *Trabajo realizado:* ${f.workPerformed?.value || "—"}${f.workPerformed ? provenanceTag(f.workPerformed.provenance) : ""}`,
        `• *Materiales:* ${f.materialsUsed ? formatMaterialsValue(f.materialsUsed.value) : "—"}`,
        `• *Pruebas:* ${f.testsPerformed?.value || "—"}${f.testsPerformed ? provenanceTag(f.testsPerformed.provenance) : ""}`,
        `• *Pendientes:* ${f.pendingWork ? formatPendingValue(f.pendingWork.value) : "—"}`,
        "",
        `¿Confirmas que estos datos son correctos?`,
    ];
    return {
        kind: "buttons",
        body: lines.join("\n"),
        buttons: [
            { id: "draft_confirm", title: "Confirmar" },
            { id: "draft_correct", title: "Corregir" },
            { id: "draft_pause", title: "Pausar" },
        ],
        footer: "HECHO App • Confirmación humana",
    };
}
function buildDraftReadyReply(draft) {
    const targetNote = draft.mode === "EXISTING_TICKET"
        ? `Listo para registrarse sobre la orden *${draft.ticketNumber || draft.ticketId}*.`
        : draft.mode === "SUBTICKET_DRAFT"
            ? `Listo para crearse como *Subticket* vinculado a *${draft.parentTicketNumber || "orden padre"}* (Fase 4).`
            : `Listo para enviarse como *Borrador de ticket nuevo* a validación de gerencia (Fase 4).`;
    return {
        kind: "buttons",
        body: `🎯 *Borrador confirmado y validado*\n\n` +
            `• ID de borrador: \`${draft.draftKey}\`\n` +
            `• Estado: *LISTO PARA REGISTRO (Fase 3)*\n` +
            `• ${targetNote}\n\n` +
            `_(En Fase 4 activaremos la escritura transaccional en HECHO App con numeración oficial y notificación al supervisor.)_`,
        buttons: [
            { id: "menu_tickets", title: "Mis órdenes" },
            { id: "menu_drafts", title: "Mis borradores" },
            { id: "menu_help", title: "Ayuda" },
        ],
        footer: "HECHO App • Trazabilidad activa",
    };
}
function buildDraftCommittedReply(params) {
    const heading = params.alreadyCommitted
        ? `✅ *Registro ya confirmado previamente*`
        : params.mode === "SUBTICKET_DRAFT"
            ? `✅ *Subticket registrado en HECHO App*`
            : params.mode === "NEW_TICKET_DRAFT"
                ? params.isDraftRecord
                    ? `✅ *Borrador registrado en HECHO App*`
                    : `✅ *Nueva orden registrada en HECHO App*`
                : `✅ *Informe técnico registrado en HECHO App*`;
    const statusLine = params.validationStatus === "VALIDATED"
        ? "Validado (Abierto)"
        : params.mode === "EXISTING_TICKET"
            ? "En ejecución — Pendiente de validación"
            : "Borrador — Pendiente de validación por gerencia";
    const parentLine = params.mode === "SUBTICKET_DRAFT" && params.parentTicketNumber
        ? `• *Orden padre:* ${params.parentTicketNumber}\n`
        : "";
    const notifyLine = params.notifiedSupervisorsCount > 0
        ? `🔔 Supervisores notificados en HECHO App (${params.notifiedSupervisorsCount}).`
        : `📝 Registro guardado con trazabilidad completa en HECHO App.`;
    return {
        kind: "buttons",
        body: `${heading}\n\n` +
            `• *Número:* ${params.ticketNumber}\n` +
            `${parentLine}` +
            `• *ID de registro:* \`${params.ticketId}\`\n` +
            `• *Estado:* ${statusLine}\n\n` +
            `${notifyLine}`,
        buttons: [
            { id: "menu_tickets", title: "Mis órdenes" },
            { id: "menu_drafts", title: "Mis borradores" },
            { id: "menu_help", title: "Ayuda" },
        ],
        footer: "HECHO App • Registro verificado",
    };
}
function buildOpenDraftsListReply(collaborator, drafts) {
    if (drafts.length === 0) {
        return {
            kind: "buttons",
            body: `📂 *${collaborator.name}*, no tienes borradores abiertos o pausados en este momento.`,
            buttons: [
                { id: "menu_tickets", title: "Mis órdenes" },
                { id: "draft_mode_new", title: "Borrador nuevo" },
                { id: "menu_help", title: "Ayuda" },
            ],
            footer: "HECHO App • Borradores",
        };
    }
    const rows = drafts.slice(0, 10).map((d) => {
        const title = d.ticketNumber || (d.mode === "SUBTICKET_DRAFT" ? "Subticket extra" : "Borrador nuevo");
        const loc = d.locationLabel || d.fields.clientOrLocationRef?.value || "Sin ubicación";
        const progress = d.missingFields.length === 0 ? "Listo p/confirmar" : `Faltan ${d.missingFields.length}`;
        return {
            id: `draft_resume:${d.draftKey}`,
            title: title.slice(0, 24),
            description: `${loc} • ${progress}`.slice(0, 72),
        };
    });
    return {
        kind: "list",
        header: "Tus borradores abiertos",
        body: `📂 *${collaborator.name}*, tienes *${drafts.length}* borrador(es) guardado(s) sin perder información.\n` +
            `Selecciona uno para retomarlo exactamente donde lo dejaste:`,
        footer: "HECHO App • Multi-ticket",
        buttonText: "Retomar borrador",
        sections: [{ title: "Borradores guardados", rows }],
    };
}
function buildBudgetExceededReply(reason) {
    const detail = reason === "USER_DAILY_CAP_EXCEEDED"
        ? "Has alcanzado tu límite diario de consultas asistidas por IA."
        : reason === "AI_DISABLED"
            ? "El asistente de IA está pausado temporalmente por administración."
            : "Se alcanzó el presupuesto mensual configurado para el asistente de IA.";
    return {
        kind: "buttons",
        body: `⚠️ *Asistente IA en modo ahorro*\n\n` +
            `${detail}\n` +
            `Los comandos directos (*tickets*, *proyectos*, *buscar*, *borradores*) siguen funcionando con normalidad.`,
        buttons: [
            { id: "menu_tickets", title: "Mis órdenes" },
            { id: "menu_drafts", title: "Mis borradores" },
            { id: "menu_help", title: "Ayuda" },
        ],
        footer: "HECHO App • Control de costes",
    };
}
//# sourceMappingURL=replies.js.map