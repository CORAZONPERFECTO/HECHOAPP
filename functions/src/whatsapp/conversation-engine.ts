import { AiModelRunner, extractReportWithAi } from "./ai-orchestrator";
import {
    ContextStore,
    getAuthorizedProjects,
    getAuthorizedTicketDetail,
    getAuthorizedTickets,
} from "./context-service";
import { checkAiBudget, CostStore, recordAiUsage } from "./cost-guard";
import {
    computeMissingFields,
    createTechnicalDraft,
    matchTicketCandidates,
    mergeDraftExtraction,
} from "./draft-schema";
import {
    buildBudgetExceededReply,
    buildDisambiguationReply,
    buildDraftCommittedReply,
    buildDraftReadyReply,
    buildDraftSummaryReply,
    buildGuidedQuestionReply,
    buildHelpReply,
    buildNoMatchDraftModeReply,
    buildOpenDraftsListReply,
    buildProjectListReply,
    buildTicketDetailReply,
    buildTicketListReply,
    OutboundReply,
    parsePhase3Intent,
} from "./replies";
import {
    cancelActiveDraft,
    focusDraft,
    getOrCreateSession,
    listOpenDrafts,
    markDraftReadyForWrite,
    pauseActiveDraft,
    SessionStore,
} from "./session-store";
import { notifySupervisorsOnCommit, SupervisorNotifierStore } from "./supervisor-notifier";
import { commitDraftToHechoApp, TicketWriterStore } from "./ticket-writer";
import {
    AuthorizedCollaborator,
    TechnicalReportDraft,
    WhatsappInboxDocument,
    WhatsappOpsEventType,
    WhatsappSessionDoc,
} from "./types";

export interface ConversationEngineDeps {
    contextStore: ContextStore;
    sessionStore: SessionStore;
    costStore: CostStore;
    aiRunner: AiModelRunner;
    ticketWriterStore?: TicketWriterStore;
    supervisorNotifierStore?: SupervisorNotifierStore;
    logEvent: (event: WhatsappOpsEventType, details: Record<string, unknown>) => Promise<void>;
    now?: () => Date;
}

export interface ConversationTurnResult {
    reply: OutboundReply;
    intentType: string;
}

function isSimpleAffirmation(text: string): boolean {
    const clean = text
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
    return /^(si|ok|okay|correcto|confirmo|confirmar|dale|listo|perfecto)[!.\s]*$/.test(clean);
}

function formatDraftShortLabel(draft: TechnicalReportDraft | null): string | null {
    if (!draft) return null;
    return draft.ticketNumber || draft.locationLabel || draft.draftKey;
}

/**
 * Applies AI extraction to a target draft (enforcing AI budget guard and usage ledger)
 * and persists the updated draft + session state.
 */
async function runExtractionIntoDraft(params: {
    deps: ConversationEngineDeps;
    collaborator: AuthorizedCollaborator;
    session: WhatsappSessionDoc;
    draft: TechnicalReportDraft;
    rawText: string;
    wamid: string;
    now: Date;
    autoPausedLabel?: string | null;
}): Promise<OutboundReply> {
    const { deps, collaborator, session, draft, rawText, wamid, now, autoPausedLabel } = params;
    const nowIso = now.toISOString();

    const budget = await checkAiBudget(deps.costStore, collaborator.uid, now);
    if (budget.alertThresholdCrossed !== null) {
        await deps.logEvent("AI_BUDGET_ALERT", {
            wamid,
            uid: collaborator.uid,
            threshold: budget.alertThresholdCrossed,
            monthlySpentUsd: budget.monthlySpentUsd,
            monthlyCapUsd: budget.monthlyCapUsd,
        });
    }
    if (!budget.allowed) {
        await deps.logEvent("AI_BUDGET_EXCEEDED", {
            wamid,
            uid: collaborator.uid,
            reason: budget.reason,
            monthlySpentUsd: budget.monthlySpentUsd,
            userDailySpentUsd: budget.userDailySpentUsd,
        });
        return buildBudgetExceededReply(budget.reason);
    }

    const aiRes = await extractReportWithAi(deps.aiRunner, {
        userMessage: rawText,
        activeDraft: draft,
        availableTickets: [],
        lastAskedField: draft.lastAskedField,
    });

    const usageEntry = await recordAiUsage(deps.costStore, {
        uid: collaborator.uid,
        ticketId: draft.ticketId,
        draftKey: draft.draftKey,
        model: aiRes.usage.model,
        task: "EXTRACT_REPORT",
        inputTokens: aiRes.usage.inputTokens,
        outputTokens: aiRes.usage.outputTokens,
        now,
    });

    await deps.logEvent("AI_EXTRACTION_COMPLETED", {
        wamid,
        uid: collaborator.uid,
        draftKey: draft.draftKey,
        model: usageEntry.model,
        inputTokens: usageEntry.inputTokens,
        outputTokens: usageEntry.outputTokens,
        estimatedCostUsd: usageEntry.estimatedCostUsd,
    });

    const updatedDraft = mergeDraftExtraction(draft, aiRes.extraction, rawText, nowIso);
    await deps.sessionStore.saveDraft(updatedDraft);

    const nextSession: WhatsappSessionDoc = {
        ...session,
        activeDraftKey: updatedDraft.draftKey,
        state: updatedDraft.missingFields.length === 0 ? "AWAITING_CONFIRMATION" : "COLLECTING",
        pendingTextBuffer: null,
        disambiguationCandidateIds: [],
        updatedAtIso: nowIso,
    };
    await deps.sessionStore.saveSession(nextSession);

    await deps.logEvent("DRAFT_UPDATED", {
        wamid,
        uid: collaborator.uid,
        draftKey: updatedDraft.draftKey,
        mode: updatedDraft.mode,
        missingCount: updatedDraft.missingFields.length,
        turnCount: updatedDraft.turnCount,
    });

    if (updatedDraft.missingFields.length === 0) {
        return buildDraftSummaryReply(updatedDraft, autoPausedLabel);
    }

    return buildGuidedQuestionReply(updatedDraft, {
        suggestedQuestion: aiRes.extraction.suggestedFollowUpQuestion,
        autoPausedLabel,
    });
}

/**
 * Shared confirmation handler for explicit `draft_confirm` buttons and contextual "sí" replies.
 * - When `ticketWriterStore` is configured (Phase 4 / production), commits atomically into HECHOAPP
 *   and notifies active supervisors in `users/{uid}/notifications`.
 * - When `ticketWriterStore` is omitted (Phase 3 dry-run tests), marks the draft `READY_FOR_WRITE`.
 */
async function executeDraftConfirmation(
    deps: ConversationEngineDeps,
    collaborator: AuthorizedCollaborator,
    session: WhatsappSessionDoc,
    activeDraft: TechnicalReportDraft,
    wamid: string,
    now: Date
): Promise<ConversationTurnResult> {
    const nowIso = now.toISOString();

    // Phase 3 dry-run mode (no ticketWriterStore injected)
    if (!deps.ticketWriterStore) {
        const result = await markDraftReadyForWrite(deps.sessionStore, session, activeDraft, nowIso);
        if (!result.ok) {
            return {
                reply: buildGuidedQuestionReply(result.draft, {
                    prefixNote: "⚠️ Aún faltan datos obligatorios antes de poder confirmar este borrador.",
                }),
                intentType: "CONFIRM_DRAFT",
            };
        }
        await deps.logEvent("DRAFT_READY_FOR_WRITE", {
            wamid,
            uid: collaborator.uid,
            draftKey: result.draft.draftKey,
            mode: result.draft.mode,
            ticketId: result.draft.ticketId,
            parentTicketId: result.draft.parentTicketId,
        });
        return { reply: buildDraftReadyReply(result.draft), intentType: "CONFIRM_DRAFT" };
    }

    // Phase 4: Atomic transactional write into HECHOAPP (`tickets`, `ticketEvents`, `auditLogs`, `counters`)
    const commitRes = await commitDraftToHechoApp({
        store: deps.ticketWriterStore,
        collaborator,
        draftKey: activeDraft.draftKey,
        wamid,
        now,
    });

    if (!commitRes.ok || !commitRes.ticketId || !commitRes.ticketNumber) {
        await deps.logEvent("DRAFT_COMMIT_FAILED", {
            wamid,
            uid: collaborator.uid,
            draftKey: activeDraft.draftKey,
            errorCode: commitRes.errorCode || "UNKNOWN",
        });

        if (commitRes.errorCode === "INCOMPLETE_DRAFT" && commitRes.draft) {
            return {
                reply: buildGuidedQuestionReply(commitRes.draft, {
                    prefixNote: "⚠️ Aún faltan datos obligatorios antes de registrar este informe.",
                }),
                intentType: "CONFIRM_DRAFT",
            };
        }
        if (commitRes.errorCode === "ACCESS_DENIED") {
            return {
                reply: {
                    kind: "buttons",
                    body: "🔒 No tienes permisos para registrar avances en esa orden.",
                    buttons: [{ id: "menu_tickets", title: "Mis órdenes" }],
                    footer: "HECHO App • Seguridad",
                },
                intentType: "CONFIRM_DRAFT",
            };
        }
        return {
            reply: {
                kind: "buttons",
                body: "⚠️ No pude completar el registro porque la orden o el borrador ya no están disponibles.",
                buttons: [
                    { id: "menu_tickets", title: "Mis órdenes" },
                    { id: "menu_drafts", title: "Mis borradores" },
                ],
                footer: "HECHO App",
            },
            intentType: "CONFIRM_DRAFT",
        };
    }

    await deps.logEvent("DRAFT_COMMITTED", {
        wamid,
        uid: collaborator.uid,
        draftKey: activeDraft.draftKey,
        mode: activeDraft.mode,
        ticketId: commitRes.ticketId,
        ticketNumber: commitRes.ticketNumber,
        eventId: commitRes.eventId || null,
        alreadyCommitted: Boolean(commitRes.alreadyCommitted),
        isSubticket: Boolean(commitRes.isSubticket),
        isDraftRecord: Boolean(commitRes.isDraftRecord),
    });

    // Notify active supervisors in-app (non-blocking: commit is already durable)
    let notifiedSupervisorsCount = 0;
    if (deps.supervisorNotifierStore && !commitRes.alreadyCommitted) {
        try {
            const notifRes = await notifySupervisorsOnCommit({
                store: deps.supervisorNotifierStore,
                collaborator,
                mode: activeDraft.mode,
                ticketId: commitRes.ticketId,
                ticketNumber: commitRes.ticketNumber,
                draftKey: activeDraft.draftKey,
                isDraftRecord: Boolean(commitRes.isDraftRecord),
                parentTicketNumber: commitRes.parentTicketNumber,
                summaryLine:
                    activeDraft.fields.workPerformed?.value ||
                    activeDraft.fields.reportedFault?.value ||
                    undefined,
            });
            notifiedSupervisorsCount = notifRes.notifiedCount;
            if (notifRes.notifiedCount > 0) {
                await deps.logEvent("SUPERVISOR_NOTIFIED", {
                    wamid,
                    uid: collaborator.uid,
                    ticketId: commitRes.ticketId,
                    ticketNumber: commitRes.ticketNumber,
                    recipientCount: notifRes.notifiedCount,
                });
            }
        } catch (notifErr) {
            console.error("[executeDraftConfirmation] Non-fatal supervisor notification error:", notifErr);
        }
    }

    return {
        reply: buildDraftCommittedReply({
            mode: activeDraft.mode,
            ticketId: commitRes.ticketId,
            ticketNumber: commitRes.ticketNumber,
            isDraftRecord: Boolean(commitRes.isDraftRecord),
            parentTicketNumber: commitRes.parentTicketNumber,
            validationStatus: commitRes.validationStatus,
            notifiedSupervisorsCount,
            alreadyCommitted: commitRes.alreadyCommitted,
        }),
        intentType: "CONFIRM_DRAFT",
    };
}

/**
 * Pure, fully testable Phase 3/4 conversational engine for authorized HECHOAPP collaborators.
 * - Deterministic commands and quick buttons run at $0 AI cost.
 * - Natural language reports pass through the budget guard and Gemini extraction.
 * - Multiple open drafts are strictly isolated via `focusDraft` / `pauseActiveDraft`.
 * - Phase 4 commits confirmed drafts atomically into `tickets`, `ticketEvents`, `auditLogs`, and notifies supervisors.
 */
export async function processCollaboratorTurn(
    deps: ConversationEngineDeps,
    collaborator: AuthorizedCollaborator,
    doc: Pick<WhatsappInboxDocument, "type" | "text" | "interactiveReplyId">,
    wamid: string
): Promise<ConversationTurnResult> {
    const now = deps.now ? deps.now() : new Date();
    const nowIso = now.toISOString();
    const session = await getOrCreateSession(deps.sessionStore, collaborator.uid, nowIso);
    const intent = parsePhase3Intent(doc);

    // 1. Deterministic Navigation & Read-Only Context Commands ($0 AI cost)
    if (intent.type === "HELP") {
        const openDrafts = await listOpenDrafts(deps.sessionStore, collaborator.uid);
        return { reply: buildHelpReply(collaborator, openDrafts.length), intentType: intent.type };
    }

    if (intent.type === "LIST_PROJECTS") {
        const projects = await getAuthorizedProjects(deps.contextStore, collaborator);
        await deps.logEvent("CONTEXT_VIEWED", {
            wamid,
            uid: collaborator.uid,
            view: "PROJECTS",
            count: projects.length,
        });
        return { reply: buildProjectListReply(collaborator, projects), intentType: intent.type };
    }

    if (intent.type === "LIST_TICKETS") {
        const tickets = await getAuthorizedTickets(deps.contextStore, collaborator);
        await deps.logEvent("CONTEXT_VIEWED", {
            wamid,
            uid: collaborator.uid,
            view: "LIST_TICKETS",
            count: tickets.length,
        });
        return { reply: buildTicketListReply(collaborator, tickets), intentType: intent.type };
    }

    if (intent.type === "SEARCH_TICKETS") {
        const tickets = await getAuthorizedTickets(deps.contextStore, collaborator, intent.query);
        await deps.logEvent("CONTEXT_VIEWED", {
            wamid,
            uid: collaborator.uid,
            view: "SEARCH_TICKETS",
            query: intent.query,
            count: tickets.length,
        });
        return { reply: buildTicketListReply(collaborator, tickets, intent.query), intentType: intent.type };
    }

    if (intent.type === "SELECT_TICKET") {
        const detail = await getAuthorizedTicketDetail(deps.contextStore, collaborator, intent.ticketId);
        if (!detail.allowed) {
            await deps.logEvent("ACCESS_DENIED", {
                wamid,
                uid: collaborator.uid,
                ticketId: intent.ticketId,
            });
            return {
                reply: {
                    kind: "buttons",
                    body: "🔒 No tienes permisos para consultar esa orden.",
                    buttons: [{ id: "menu_tickets", title: "Ver mis órdenes" }],
                    footer: "HECHO App • Seguridad",
                },
                intentType: intent.type,
            };
        }
        if (!detail.ticket) {
            return {
                reply: {
                    kind: "buttons",
                    body: "⚠️ No encontré esa orden. Puede haber sido cerrada o eliminada.",
                    buttons: [{ id: "menu_tickets", title: "Ver órdenes" }],
                    footer: "HECHO App",
                },
                intentType: intent.type,
            };
        }

        // If user was choosing an order after a no-match buffered report, attach buffer directly
        if (session.state === "DISAMBIGUATING" && session.pendingTextBuffer) {
            const existing = await deps.sessionStore.getDraft(collaborator.uid, `ticket_${detail.ticket.id}`);
            const targetDraft =
                existing && existing.status !== "CANCELLED" && existing.status !== "COMMITTED"
                    ? existing
                    : createTechnicalDraft({
                        uid: collaborator.uid,
                        mode: "EXISTING_TICKET",
                        ticket: detail.ticket,
                        nowIso,
                    });
            const focused = await focusDraft(deps.sessionStore, session, targetDraft, nowIso);
            const reply = await runExtractionIntoDraft({
                deps,
                collaborator,
                session: focused.session,
                draft: focused.draft,
                rawText: session.pendingTextBuffer,
                wamid,
                now,
                autoPausedLabel: formatDraftShortLabel(focused.autoPausedDraft),
            });
            return { reply, intentType: "DISAMBIGUATE_PICK_TICKET" };
        }

        await deps.logEvent("CONTEXT_VIEWED", {
            wamid,
            uid: collaborator.uid,
            view: "TICKET_DETAIL",
            ticketId: detail.ticket.id,
            ticketNumber: detail.ticket.ticketNumber,
        });
        return { reply: buildTicketDetailReply(collaborator, detail.ticket), intentType: intent.type };
    }

    if (intent.type === "LIST_DRAFTS") {
        const drafts = await listOpenDrafts(deps.sessionStore, collaborator.uid);
        return { reply: buildOpenDraftsListReply(collaborator, drafts), intentType: intent.type };
    }

    // 2. Draft Lifecycle Controls ($0 AI cost)
    if (intent.type === "PAUSE_DRAFT") {
        const { pausedDraft } = await pauseActiveDraft(deps.sessionStore, session, nowIso);
        if (!pausedDraft) {
            return {
                reply: {
                    kind: "buttons",
                    body: "ℹ️ No tienes ningún borrador activo en este momento.",
                    buttons: [
                        { id: "menu_tickets", title: "Mis órdenes" },
                        { id: "menu_drafts", title: "Mis borradores" },
                    ],
                    footer: "HECHO App",
                },
                intentType: intent.type,
            };
        }
        await deps.logEvent("DRAFT_PAUSED", {
            wamid,
            uid: collaborator.uid,
            draftKey: pausedDraft.draftKey,
            missingCount: pausedDraft.missingFields.length,
        });
        return {
            reply: {
                kind: "buttons",
                body:
                    `⏸️ *Borrador pausado:* ${formatDraftShortLabel(pausedDraft)}\n\n` +
                    `Toda la información capturada quedó guardada de forma segura. Puedes trabajar otra orden y retomarlo cuando quieras escribiendo *borradores*.`,
                buttons: [
                    { id: "menu_drafts", title: "Mis borradores" },
                    { id: "menu_tickets", title: "Mis órdenes" },
                ],
                footer: "HECHO App • Multi-ticket",
            },
            intentType: intent.type,
        };
    }

    if (intent.type === "CANCEL_DRAFT") {
        const { cancelledDraft } = await cancelActiveDraft(deps.sessionStore, session, nowIso);
        if (!cancelledDraft) {
            return {
                reply: {
                    kind: "buttons",
                    body: "ℹ️ No había un borrador activo para cancelar.",
                    buttons: [{ id: "menu_tickets", title: "Mis órdenes" }],
                },
                intentType: intent.type,
            };
        }
        await deps.logEvent("DRAFT_CANCELLED", {
            wamid,
            uid: collaborator.uid,
            draftKey: cancelledDraft.draftKey,
        });
        return {
            reply: {
                kind: "buttons",
                body: `🗑️ Borrador *${formatDraftShortLabel(cancelledDraft)}* cancelado.`,
                buttons: [
                    { id: "menu_tickets", title: "Mis órdenes" },
                    { id: "menu_drafts", title: "Mis borradores" },
                ],
            },
            intentType: intent.type,
        };
    }

    if (intent.type === "RESUME_DRAFT") {
        const draft = await deps.sessionStore.getDraft(collaborator.uid, intent.draftKey);
        if (!draft || draft.status === "CANCELLED" || draft.status === "COMMITTED") {
            return {
                reply: {
                    kind: "buttons",
                    body: "⚠️ Ese borrador ya no está disponible.",
                    buttons: [{ id: "menu_drafts", title: "Mis borradores" }],
                },
                intentType: intent.type,
            };
        }
        const focused = await focusDraft(deps.sessionStore, session, draft, nowIso);
        await deps.logEvent("DRAFT_RESUMED", {
            wamid,
            uid: collaborator.uid,
            draftKey: focused.draft.draftKey,
            missingCount: focused.draft.missingFields.length,
        });
        const autoPausedLabel = formatDraftShortLabel(focused.autoPausedDraft);
        const reply =
            focused.draft.missingFields.length === 0
                ? buildDraftSummaryReply(focused.draft, autoPausedLabel)
                : buildGuidedQuestionReply(focused.draft, {
                    autoPausedLabel,
                    prefixNote: "▶️ *Borrador retomado exactamente donde lo dejaste.*",
                });
        return { reply, intentType: intent.type };
    }

    if (intent.type === "START_TICKET_REPORT" || intent.type === "DISAMBIGUATE_PICK_TICKET") {
        const detail = await getAuthorizedTicketDetail(deps.contextStore, collaborator, intent.ticketId);
        if (!detail.allowed) {
            await deps.logEvent("ACCESS_DENIED", {
                wamid,
                uid: collaborator.uid,
                ticketId: intent.ticketId,
            });
            return {
                reply: {
                    kind: "buttons",
                    body: "🔒 No tienes permisos para reportar sobre esa orden.",
                    buttons: [{ id: "menu_tickets", title: "Mis órdenes" }],
                },
                intentType: intent.type,
            };
        }
        if (!detail.ticket) {
            return {
                reply: {
                    kind: "buttons",
                    body: "⚠️ No encontré esa orden activa.",
                    buttons: [{ id: "menu_tickets", title: "Mis órdenes" }],
                },
                intentType: intent.type,
            };
        }

        const existing = await deps.sessionStore.getDraft(collaborator.uid, `ticket_${detail.ticket.id}`);
        const isReusable =
            existing &&
            existing.status !== "CANCELLED" &&
            existing.status !== "COMMITTED" &&
            existing.status !== "READY_FOR_WRITE";

        const baseDraft = isReusable
            ? existing
            : createTechnicalDraft({
                uid: collaborator.uid,
                mode: "EXISTING_TICKET",
                ticket: detail.ticket,
                nowIso,
            });

        const focused = await focusDraft(deps.sessionStore, session, baseDraft, nowIso);
        if (!isReusable) {
            await deps.logEvent("DRAFT_CREATED", {
                wamid,
                uid: collaborator.uid,
                draftKey: focused.draft.draftKey,
                mode: focused.draft.mode,
                ticketId: detail.ticket.id,
            });
        }

        const autoPausedLabel = formatDraftShortLabel(focused.autoPausedDraft);

        // If coming from disambiguation with buffered natural-language text, extract it now
        if (intent.type === "DISAMBIGUATE_PICK_TICKET" && session.pendingTextBuffer) {
            const reply = await runExtractionIntoDraft({
                deps,
                collaborator,
                session: focused.session,
                draft: focused.draft,
                rawText: session.pendingTextBuffer,
                wamid,
                now,
                autoPausedLabel,
            });
            return { reply, intentType: intent.type };
        }

        const reply =
            focused.draft.missingFields.length === 0
                ? buildDraftSummaryReply(focused.draft, autoPausedLabel)
                : buildGuidedQuestionReply(focused.draft, {
                    autoPausedLabel,
                    prefixNote: isReusable
                        ? "▶️ *Retomando tu borrador abierto para esta orden.*"
                        : "📝 *Iniciamos el reporte guiado.* Puedes responder en un solo mensaje natural o paso a paso.",
                });
        return { reply, intentType: intent.type };
    }

    if (intent.type === "START_SUBTICKET_DRAFT" || intent.type === "START_NEW_TICKET_DRAFT") {
        const mode = intent.type === "START_SUBTICKET_DRAFT" ? "SUBTICKET_DRAFT" : "NEW_TICKET_DRAFT";
        let parentTicket = null;
        if (mode === "SUBTICKET_DRAFT") {
            const tickets = await getAuthorizedTickets(deps.contextStore, collaborator);
            if (session.activeDraftKey) {
                const current = await deps.sessionStore.getDraft(collaborator.uid, session.activeDraftKey);
                if (current?.ticketId) {
                    parentTicket = tickets.find((t) => t.id === current.ticketId) || null;
                }
            }
            if (!parentTicket && tickets.length === 1) {
                parentTicket = tickets[0];
            }
        }

        const draft = createTechnicalDraft({
            uid: collaborator.uid,
            mode,
            parentTicket,
            nowIso,
            suffix: `${now.getTime()}`,
        });
        const focused = await focusDraft(deps.sessionStore, session, draft, nowIso);
        await deps.logEvent("DRAFT_CREATED", {
            wamid,
            uid: collaborator.uid,
            draftKey: focused.draft.draftKey,
            mode,
            parentTicketId: parentTicket?.id || null,
        });

        const autoPausedLabel = formatDraftShortLabel(focused.autoPausedDraft);
        if (session.pendingTextBuffer) {
            const reply = await runExtractionIntoDraft({
                deps,
                collaborator,
                session: focused.session,
                draft: focused.draft,
                rawText: session.pendingTextBuffer,
                wamid,
                now,
                autoPausedLabel,
            });
            return { reply, intentType: intent.type };
        }

        return {
            reply: buildGuidedQuestionReply(focused.draft, {
                autoPausedLabel,
                prefixNote:
                    mode === "SUBTICKET_DRAFT"
                        ? "➕ *Borrador de servicio adicional (Subticket) iniciado.*"
                        : "📝 *Borrador de ticket nuevo iniciado (requerirá validación de gerencia).*",
            }),
            intentType: intent.type,
        };
    }

    // 3. Active-Draft Quick Buttons & Confirmation ($0 AI cost)
    if (
        intent.type === "QUICK_NO_MATERIALS" ||
        intent.type === "QUICK_NO_PENDING" ||
        intent.type === "CORRECT_DRAFT" ||
        intent.type === "CONFIRM_DRAFT"
    ) {
        const activeDraft = session.activeDraftKey
            ? await deps.sessionStore.getDraft(collaborator.uid, session.activeDraftKey)
            : null;

        if (!activeDraft) {
            return {
                reply: {
                    kind: "buttons",
                    body: "ℹ️ No tienes un borrador activo en este momento. Selecciona una orden o retoma un borrador guardado.",
                    buttons: [
                        { id: "menu_tickets", title: "Mis órdenes" },
                        { id: "menu_drafts", title: "Mis borradores" },
                    ],
                },
                intentType: intent.type,
            };
        }

        if (intent.type === "QUICK_NO_MATERIALS") {
            const nextDraft: TechnicalReportDraft = {
                ...activeDraft,
                fields: {
                    ...activeDraft.fields,
                    materialsUsed: { value: "NINGUNO", provenance: "DECLARED", updatedAtIso: nowIso },
                },
                updatedAtIso: nowIso,
            };
            nextDraft.missingFields = computeMissingFields(nextDraft);
            nextDraft.lastAskedField = nextDraft.missingFields[0] || null;
            nextDraft.status = nextDraft.missingFields.length === 0 ? "AWAITING_CONFIRMATION" : "COLLECTING";
            await deps.sessionStore.saveDraft(nextDraft);
            await deps.sessionStore.saveSession({
                ...session,
                state: nextDraft.missingFields.length === 0 ? "AWAITING_CONFIRMATION" : "COLLECTING",
                updatedAtIso: nowIso,
            });
            return {
                reply:
                    nextDraft.missingFields.length === 0
                        ? buildDraftSummaryReply(nextDraft)
                        : buildGuidedQuestionReply(nextDraft, { prefixNote: "✅ Materiales registrados: *Ninguno*." }),
                intentType: intent.type,
            };
        }

        if (intent.type === "QUICK_NO_PENDING") {
            const nextDraft: TechnicalReportDraft = {
                ...activeDraft,
                fields: {
                    ...activeDraft.fields,
                    pendingWork: {
                        value: { hasPending: false, details: null },
                        provenance: "DECLARED",
                        updatedAtIso: nowIso,
                    },
                },
                updatedAtIso: nowIso,
            };
            nextDraft.missingFields = computeMissingFields(nextDraft);
            nextDraft.lastAskedField = nextDraft.missingFields[0] || null;
            nextDraft.status = nextDraft.missingFields.length === 0 ? "AWAITING_CONFIRMATION" : "COLLECTING";
            await deps.sessionStore.saveDraft(nextDraft);
            await deps.sessionStore.saveSession({
                ...session,
                state: nextDraft.missingFields.length === 0 ? "AWAITING_CONFIRMATION" : "COLLECTING",
                updatedAtIso: nowIso,
            });
            return {
                reply:
                    nextDraft.missingFields.length === 0
                        ? buildDraftSummaryReply(nextDraft)
                        : buildGuidedQuestionReply(nextDraft, { prefixNote: "✅ Registrado: *Sin trabajos pendientes*." }),
                intentType: intent.type,
            };
        }

        if (intent.type === "CORRECT_DRAFT") {
            const editable: TechnicalReportDraft = {
                ...activeDraft,
                status: "COLLECTING",
                correctionMode: true,
                updatedAtIso: nowIso,
            };
            await deps.sessionStore.saveDraft(editable);
            await deps.sessionStore.saveSession({
                ...session,
                state: "COLLECTING",
                updatedAtIso: nowIso,
            });
            return {
                reply: {
                    kind: "buttons",
                    body:
                        `✏️ *Modo corrección activado*\n\n` +
                        `Escríbeme qué dato deseas corregir (por ejemplo: _"El equipo es Split 24,000 BTU"_ o _"Usé 1 capacitor de 45uF y cinta aislante"_).`,
                    buttons: [{ id: "draft_pause", title: "Pausar borrador" }],
                    footer: "HECHO App • Corrección",
                },
                intentType: intent.type,
            };
        }

        // CONFIRM_DRAFT
        return executeDraftConfirmation(deps, collaborator, session, activeDraft, wamid, now);
    }

    // 4. Unsupported Media (Phase 5 placeholder without losing active draft)
    if (intent.type === "UNSUPPORTED_MEDIA") {
        return {
            reply: {
                kind: "buttons",
                body:
                    `📎 Recibí tu archivo tipo *${intent.mediaType}*.\n\n` +
                    `El procesamiento automático de notas de voz, fotos y documentos se activará en la *Fase 5*. ` +
                    `Tu borrador actual sigue intacto — por ahora puedes escribirme el detalle por texto.`,
                buttons: [
                    { id: "menu_drafts", title: "Mis borradores" },
                    { id: "menu_tickets", title: "Mis órdenes" },
                ],
                footer: "HECHO App • Fase 4 (Texto)",
            },
            intentType: intent.type,
        };
    }

    // 5. Natural Language Free-Text Report (AI Assisted + Cost Guard)
    const activeDraft = session.activeDraftKey
        ? await deps.sessionStore.getDraft(collaborator.uid, session.activeDraftKey)
        : null;

    // Contextual affirmation while awaiting confirmation -> $0 AI cost
    if (activeDraft && session.state === "AWAITING_CONFIRMATION" && isSimpleAffirmation(intent.text)) {
        return executeDraftConfirmation(deps, collaborator, session, activeDraft, wamid, now);
    }

    // 5a. Existing active draft -> extract directly into it
    if (activeDraft && activeDraft.status !== "CANCELLED" && activeDraft.status !== "COMMITTED") {
        const reply = await runExtractionIntoDraft({
            deps,
            collaborator,
            session,
            draft: activeDraft,
            rawText: intent.text,
            wamid,
            now,
        });
        return { reply, intentType: intent.type };
    }

    // 5b. No active draft -> check AI budget, extract hint & fields, then match authorized tickets
    const budget = await checkAiBudget(deps.costStore, collaborator.uid, now);
    if (budget.alertThresholdCrossed !== null) {
        await deps.logEvent("AI_BUDGET_ALERT", {
            wamid,
            uid: collaborator.uid,
            threshold: budget.alertThresholdCrossed,
            monthlySpentUsd: budget.monthlySpentUsd,
            monthlyCapUsd: budget.monthlyCapUsd,
        });
    }
    if (!budget.allowed) {
        await deps.logEvent("AI_BUDGET_EXCEEDED", {
            wamid,
            uid: collaborator.uid,
            reason: budget.reason,
            monthlySpentUsd: budget.monthlySpentUsd,
            userDailySpentUsd: budget.userDailySpentUsd,
        });
        return { reply: buildBudgetExceededReply(budget.reason), intentType: "AI_BUDGET_EXCEEDED" };
    }

    const authorizedTickets = await getAuthorizedTickets(deps.contextStore, collaborator);
    const aiRes = await extractReportWithAi(deps.aiRunner, {
        userMessage: intent.text,
        activeDraft: null,
        availableTickets: authorizedTickets,
    });

    const usageEntry = await recordAiUsage(deps.costStore, {
        uid: collaborator.uid,
        ticketId: null,
        draftKey: null,
        model: aiRes.usage.model,
        task: "EXTRACT_REPORT",
        inputTokens: aiRes.usage.inputTokens,
        outputTokens: aiRes.usage.outputTokens,
        now,
    });

    await deps.logEvent("AI_EXTRACTION_COMPLETED", {
        wamid,
        uid: collaborator.uid,
        draftKey: null,
        model: usageEntry.model,
        inputTokens: usageEntry.inputTokens,
        outputTokens: usageEntry.outputTokens,
        estimatedCostUsd: usageEntry.estimatedCostUsd,
    });

    const candidates = matchTicketCandidates(
        authorizedTickets,
        aiRes.extraction.locationOrTicketHint || aiRes.extraction.clientOrLocationRef,
        intent.text
    );

    if (candidates.length === 1) {
        const matched = candidates[0];
        const existing = await deps.sessionStore.getDraft(collaborator.uid, `ticket_${matched.id}`);
        const isReusable =
            existing &&
            existing.status !== "CANCELLED" &&
            existing.status !== "COMMITTED" &&
            existing.status !== "READY_FOR_WRITE";

        const baseDraft = isReusable
            ? existing
            : createTechnicalDraft({
                uid: collaborator.uid,
                mode: "EXISTING_TICKET",
                ticket: matched,
                nowIso,
            });

        const merged = mergeDraftExtraction(baseDraft, aiRes.extraction, intent.text, nowIso);
        const focused = await focusDraft(deps.sessionStore, session, merged, nowIso);

        await deps.logEvent(isReusable ? "DRAFT_UPDATED" : "DRAFT_CREATED", {
            wamid,
            uid: collaborator.uid,
            draftKey: focused.draft.draftKey,
            mode: focused.draft.mode,
            ticketId: matched.id,
            missingCount: focused.draft.missingFields.length,
        });

        const reply =
            focused.draft.missingFields.length === 0
                ? buildDraftSummaryReply(focused.draft)
                : buildGuidedQuestionReply(focused.draft, {
                    suggestedQuestion: aiRes.extraction.suggestedFollowUpQuestion,
                });
        return { reply, intentType: intent.type };
    }

    if (candidates.length > 1) {
        await deps.sessionStore.saveSession({
            ...session,
            state: "DISAMBIGUATING",
            pendingTextBuffer: intent.text.slice(0, 1000),
            disambiguationCandidateIds: candidates.slice(0, 10).map((c) => c.id),
            updatedAtIso: nowIso,
        });
        return {
            reply: buildDisambiguationReply(collaborator, candidates),
            intentType: "DISAMBIGUATE_TICKETS",
        };
    }

    // 0 matching tickets -> offer Subticket / New Draft / Choose Order
    await deps.sessionStore.saveSession({
        ...session,
        state: "DISAMBIGUATING",
        pendingTextBuffer: intent.text.slice(0, 1000),
        disambiguationCandidateIds: [],
        updatedAtIso: nowIso,
    });
    return {
        reply: buildNoMatchDraftModeReply(collaborator, authorizedTickets.length > 0),
        intentType: "DISAMBIGUATE_NO_MATCH",
    };
}
