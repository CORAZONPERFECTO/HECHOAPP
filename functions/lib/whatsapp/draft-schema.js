"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FIELD_QUESTIONS_ES = exports.FIELD_LABELS_ES = void 0;
exports.sanitizeAiExtraction = sanitizeAiExtraction;
exports.buildDraftKey = buildDraftKey;
exports.createTechnicalDraft = createTechnicalDraft;
exports.computeMissingFields = computeMissingFields;
exports.mergeDraftExtraction = mergeDraftExtraction;
exports.matchTicketCandidates = matchTicketCandidates;
const context_service_1 = require("./context-service");
exports.FIELD_LABELS_ES = {
    clientOrLocationRef: "Cliente / Villa / Ubicación",
    equipmentRef: "Equipo intervenido",
    reportedFault: "Falla reportada",
    technicalDiagnosis: "Diagnóstico técnico",
    workPerformed: "Trabajo realizado",
    materialsUsed: "Materiales utilizados",
    testsPerformed: "Pruebas realizadas",
    pendingWork: "Trabajo pendiente",
    evidenceNote: "Evidencias fotográficas",
};
exports.FIELD_QUESTIONS_ES = {
    clientOrLocationRef: "¿En qué cliente, villa o apartamento realizaste este servicio?",
    equipmentRef: "¿Cuál equipo interviniste (ej. Split sala 18,000 BTU, manejadora, condensador)?",
    reportedFault: "¿Cuál fue la falla o problema reportado inicialmente?",
    technicalDiagnosis: "¿Cuál fue tu diagnóstico técnico (causa raíz encontrada)?",
    workPerformed: "¿Qué trabajo realizaste exactamente?",
    materialsUsed: "¿Utilizaste algún material o repuesto? (si no usaste ninguno, toca *Sin materiales*)",
    testsPerformed: "¿Qué pruebas realizaste para confirmar el funcionamiento (ej. drenaje, presión, amperaje, enfriamiento)?",
    pendingWork: "¿Queda algún trabajo pendiente o recomendación? (si quedó listo, toca *Sin pendientes*)",
    evidenceNote: "¿Tienes fotos como evidencia de este trabajo?",
};
function cleanString(val, maxLen = 400) {
    if (typeof val !== "string")
        return null;
    const trimmed = val.trim();
    if (!trimmed)
        return null;
    return trimmed.slice(0, maxLen);
}
/**
 * Strictly sanitizes AI JSON output so injected/unexpected fields (prices, status, approvals) are dropped.
 */
function sanitizeAiExtraction(raw) {
    if (!raw || typeof raw !== "object")
        return {};
    const obj = raw;
    const materialsRaw = Array.isArray(obj.materialsUsed)
        ? obj.materialsUsed
            .map((m) => cleanString(m, 120))
            .filter((m) => Boolean(m))
            .slice(0, 20)
        : null;
    let pendingWork = null;
    if (obj.pendingWork && typeof obj.pendingWork === "object") {
        const pw = obj.pendingWork;
        if (typeof pw.hasPending === "boolean") {
            pendingWork = {
                hasPending: pw.hasPending,
                details: cleanString(pw.details, 300),
            };
        }
    }
    const inferredFields = Array.isArray(obj.inferredFields)
        ? obj.inferredFields.filter((f) => typeof f === "string")
        : [];
    return {
        locationOrTicketHint: cleanString(obj.locationOrTicketHint, 120),
        clientOrLocationRef: cleanString(obj.clientOrLocationRef, 160),
        equipmentRef: cleanString(obj.equipmentRef, 160),
        reportedFault: cleanString(obj.reportedFault, 300),
        technicalDiagnosis: cleanString(obj.technicalDiagnosis, 400),
        workPerformed: cleanString(obj.workPerformed, 500),
        materialsUsed: materialsRaw && materialsRaw.length > 0 ? materialsRaw : null,
        noMaterialsUsed: obj.noMaterialsUsed === true,
        testsPerformed: cleanString(obj.testsPerformed, 300),
        pendingWork,
        inferredFields,
        suggestedFollowUpQuestion: cleanString(obj.suggestedFollowUpQuestion, 240),
    };
}
function buildDraftKey(mode, ticketId, suffix) {
    if (mode === "EXISTING_TICKET" && ticketId) {
        return `ticket_${ticketId}`;
    }
    if (mode === "SUBTICKET_DRAFT" && ticketId) {
        return `subticket_${ticketId}_${suffix || Date.now()}`;
    }
    return `new_${suffix || Date.now()}`;
}
/**
 * Creates a fresh technical report draft, pre-populating known `EXISTING` fields from the ticket
 * so the assistant never re-asks information already stored in HECHOAPP.
 */
function createTechnicalDraft(params) {
    const nowIso = params.nowIso || new Date().toISOString();
    const fields = {};
    const sourceTicket = params.mode === "EXISTING_TICKET" ? params.ticket : params.parentTicket;
    if (sourceTicket) {
        const locLabel = [sourceTicket.clientName, sourceTicket.specificLocation || sourceTicket.locationName]
            .filter(Boolean)
            .join(" — ");
        fields.clientOrLocationRef = {
            value: locLabel,
            provenance: "EXISTING",
            updatedAtIso: nowIso,
        };
        if (params.mode === "EXISTING_TICKET" && sourceTicket.description) {
            fields.reportedFault = {
                value: sourceTicket.description.slice(0, 300),
                provenance: "EXISTING",
                updatedAtIso: nowIso,
            };
        }
    }
    const draftKey = buildDraftKey(params.mode, params.mode === "EXISTING_TICKET" ? params.ticket?.id : params.parentTicket?.id, params.suffix);
    const draft = {
        draftKey,
        uid: params.uid,
        mode: params.mode,
        status: "COLLECTING",
        ticketId: params.mode === "EXISTING_TICKET" ? params.ticket?.id || null : null,
        ticketNumber: params.mode === "EXISTING_TICKET" ? params.ticket?.ticketNumber || null : null,
        parentTicketId: params.mode === "SUBTICKET_DRAFT" ? params.parentTicket?.id || null : null,
        parentTicketNumber: params.mode === "SUBTICKET_DRAFT" ? params.parentTicket?.ticketNumber || null : null,
        clientName: sourceTicket?.clientName || null,
        locationLabel: sourceTicket
            ? [sourceTicket.locationName, sourceTicket.specificLocation].filter(Boolean).join(" • ")
            : null,
        serviceType: params.mode === "EXISTING_TICKET" ? params.ticket?.serviceType || null : "REPARACION",
        fields,
        missingFields: [],
        lastAskedField: null,
        correctionMode: false,
        turnCount: 0,
        rawNotesHistory: [],
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
    };
    draft.missingFields = computeMissingFields(draft);
    return draft;
}
/**
 * Deterministic check of required fields remaining on a draft.
 * Never delegated solely to an LLM prompt.
 */
function computeMissingFields(draft) {
    const missing = [];
    const f = draft.fields;
    if (draft.mode === "NEW_TICKET_DRAFT" && !f.clientOrLocationRef?.value) {
        missing.push("clientOrLocationRef");
    }
    if (!f.equipmentRef?.value)
        missing.push("equipmentRef");
    if (!f.reportedFault?.value)
        missing.push("reportedFault");
    if (!f.technicalDiagnosis?.value)
        missing.push("technicalDiagnosis");
    if (!f.workPerformed?.value)
        missing.push("workPerformed");
    if (!f.materialsUsed?.value)
        missing.push("materialsUsed");
    if (!f.testsPerformed?.value)
        missing.push("testsPerformed");
    if (!f.pendingWork?.value)
        missing.push("pendingWork");
    return missing;
}
function makeField(value, fieldName, inferredSet, nowIso) {
    const provenance = inferredSet.has(fieldName) ? "INFERRED" : "DECLARED";
    return { value, provenance, updatedAtIso: nowIso };
}
/**
 * Merges newly extracted fields into an existing draft without ever erasing previously declared fields
 * unless a new non-empty value is provided.
 */
function mergeDraftExtraction(draft, extraction, rawUserText, nowIso = new Date().toISOString()) {
    const inferredSet = new Set(extraction.inferredFields || []);
    const nextFields = { ...draft.fields };
    const shouldSet = (key, incoming) => {
        if (incoming === null || incoming === undefined)
            return false;
        if (typeof incoming === "string" && !incoming.trim())
            return false;
        // Allow overwriting EXISTING/INFERRED values or explicit corrections; also allow updating if user explicitly provides a new value.
        const existing = nextFields[key];
        if (!existing)
            return true;
        if (draft.correctionMode || existing.provenance === "EXISTING" || existing.provenance === "INFERRED") {
            return true;
        }
        // Only overwrite DECLARED if the incoming value is also DECLARED (not merely inferred)
        return !inferredSet.has(key);
    };
    if (extraction.clientOrLocationRef && shouldSet("clientOrLocationRef", extraction.clientOrLocationRef)) {
        nextFields.clientOrLocationRef = makeField(extraction.clientOrLocationRef, "clientOrLocationRef", inferredSet, nowIso);
    }
    if (extraction.equipmentRef && shouldSet("equipmentRef", extraction.equipmentRef)) {
        nextFields.equipmentRef = makeField(extraction.equipmentRef, "equipmentRef", inferredSet, nowIso);
    }
    if (extraction.reportedFault && shouldSet("reportedFault", extraction.reportedFault)) {
        nextFields.reportedFault = makeField(extraction.reportedFault, "reportedFault", inferredSet, nowIso);
    }
    if (extraction.technicalDiagnosis && shouldSet("technicalDiagnosis", extraction.technicalDiagnosis)) {
        nextFields.technicalDiagnosis = makeField(extraction.technicalDiagnosis, "technicalDiagnosis", inferredSet, nowIso);
    }
    if (extraction.workPerformed && shouldSet("workPerformed", extraction.workPerformed)) {
        nextFields.workPerformed = makeField(extraction.workPerformed, "workPerformed", inferredSet, nowIso);
    }
    if (extraction.noMaterialsUsed) {
        nextFields.materialsUsed = {
            value: "NINGUNO",
            provenance: "DECLARED",
            updatedAtIso: nowIso,
        };
    }
    else if (extraction.materialsUsed && extraction.materialsUsed.length > 0) {
        const prev = nextFields.materialsUsed?.value;
        const mergedList = Array.isArray(prev) && !draft.correctionMode
            ? Array.from(new Set([...prev, ...extraction.materialsUsed]))
            : extraction.materialsUsed;
        nextFields.materialsUsed = makeField(mergedList, "materialsUsed", inferredSet, nowIso);
    }
    if (extraction.testsPerformed && shouldSet("testsPerformed", extraction.testsPerformed)) {
        nextFields.testsPerformed = makeField(extraction.testsPerformed, "testsPerformed", inferredSet, nowIso);
    }
    if (extraction.pendingWork && shouldSet("pendingWork", extraction.pendingWork)) {
        nextFields.pendingWork = makeField(extraction.pendingWork, "pendingWork", inferredSet, nowIso);
    }
    const updatedNotes = rawUserText.trim()
        ? [...draft.rawNotesHistory, rawUserText.trim().slice(0, 500)].slice(-20)
        : draft.rawNotesHistory;
    const updated = {
        ...draft,
        fields: nextFields,
        correctionMode: false,
        turnCount: draft.turnCount + 1,
        rawNotesHistory: updatedNotes,
        updatedAtIso: nowIso,
    };
    updated.missingFields = computeMissingFields(updated);
    updated.status = updated.missingFields.length === 0 ? "AWAITING_CONFIRMATION" : "COLLECTING";
    updated.lastAskedField = updated.missingFields[0] || null;
    return updated;
}
/**
 * Matches collaborator's active tickets against a location/villa/client/ticket hint extracted from a free-text message.
 */
function matchTicketCandidates(tickets, hint, rawText) {
    if (tickets.length === 0)
        return [];
    const normalizedRaw = (0, context_service_1.normalizeSearchText)(rawText);
    const normalizedHint = (0, context_service_1.normalizeSearchText)(hint);
    // 1. Exact ticket number match in message (e.g. TK-2026-12-30-001 or last 3 digits with #)
    const byNumber = tickets.filter((t) => {
        const numNorm = (0, context_service_1.normalizeSearchText)(t.ticketNumber);
        return numNorm.length >= 4 && normalizedRaw.includes(numNorm);
    });
    if (byNumber.length > 0)
        return byNumber;
    // 2. Match by extracted location/client/villa hint tokens
    const querySource = normalizedHint || normalizedRaw;
    const scored = tickets
        .map((ticket) => {
        let score = 0;
        const specific = (0, context_service_1.normalizeSearchText)(ticket.specificLocation);
        const location = (0, context_service_1.normalizeSearchText)(ticket.locationName);
        const client = (0, context_service_1.normalizeSearchText)(ticket.clientName);
        const area = (0, context_service_1.normalizeSearchText)(ticket.locationArea);
        if (specific && specific.length >= 2 && querySource.includes(specific))
            score += 10;
        if (location && location.length >= 3 && querySource.includes(location))
            score += 6;
        if (client && client.length >= 3 && querySource.includes(client))
            score += 6;
        if (area && area.length >= 3 && querySource.includes(area))
            score += 3;
        // Also match meaningful tokens from hint (e.g., "B301" inside "Apto B301")
        if (normalizedHint) {
            const tokens = normalizedHint
                .split(/\s+/)
                .filter((tok) => tok.length >= 3 && !["apto", "apartamento", "villa", "casa", "cliente", "hotel"].includes(tok));
            const combinedTicket = `${specific} ${location} ${client} ${area}`;
            for (const tok of tokens) {
                if (combinedTicket.includes(tok))
                    score += 5;
            }
        }
        return { ticket, score };
    })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score);
    if (scored.length === 0)
        return [];
    const topScore = scored[0].score;
    return scored.filter((s) => s.score >= Math.max(5, topScore - 2)).map((s) => s.ticket);
}
//# sourceMappingURL=draft-schema.js.map