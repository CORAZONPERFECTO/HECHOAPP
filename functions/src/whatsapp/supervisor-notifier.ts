import * as admin from "firebase-admin";
import { AuthorizedCollaborator, DraftMode } from "./types";

const SUPERVISOR_ROLES = new Set(["ADMIN", "GERENTE", "GERENTE_TICKETS", "SUPERVISOR"]);

export interface SupervisorRecipient {
    uid: string;
    name: string;
    role: string;
}

export interface SupervisorNotifierStore {
    listActiveSupervisors(): Promise<SupervisorRecipient[]>;
    saveNotification(uid: string, notificationId: string, payload: Record<string, unknown>): Promise<void>;
}

export function createFirestoreSupervisorNotifierStore(
    db: FirebaseFirestore.Firestore
): SupervisorNotifierStore {
    return {
        async listActiveSupervisors() {
            const snap = await db.collection("users").limit(200).get();
            const recipients: SupervisorRecipient[] = [];

            for (const doc of snap.docs) {
                const d = doc.data() || {};
                if (d.activo === false) continue;
                const role = String(d.rol || d.role || "").trim().toUpperCase();
                if (!SUPERVISOR_ROLES.has(role)) continue;
                recipients.push({
                    uid: doc.id,
                    name: String(d.nombre || d.name || d.email || "Supervisor"),
                    role,
                });
            }

            return recipients;
        },
        async saveNotification(uid, notificationId, payload) {
            await db
                .collection("users")
                .doc(uid)
                .collection("notifications")
                .doc(notificationId)
                .set(
                    {
                        ...payload,
                        read: false,
                        createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    },
                    { merge: true }
                );
        },
    };
}

export interface NotifySupervisorsParams {
    store: SupervisorNotifierStore;
    collaborator: AuthorizedCollaborator;
    mode: DraftMode;
    ticketId: string;
    ticketNumber: string;
    draftKey: string;
    isDraftRecord: boolean;
    parentTicketNumber?: string | null;
    summaryLine?: string;
}

export interface NotifySupervisorsResult {
    notifiedCount: number;
    recipientUids: string[];
}

/**
 * Publishes real-time In-App notifications into `users/{uid}/notifications` (consumed by `NotificationBell`)
 * for active supervisors/managers using deterministic IDs so retries never create duplicate alerts.
 */
export async function notifySupervisorsOnCommit(
    params: NotifySupervisorsParams
): Promise<NotifySupervisorsResult> {
    const {
        store,
        collaborator,
        mode,
        ticketId,
        ticketNumber,
        draftKey,
        isDraftRecord,
        parentTicketNumber,
        summaryLine,
    } = params;

    const supervisors = await store.listActiveSupervisors();
    if (supervisors.length === 0) {
        return { notifiedCount: 0, recipientUids: [] };
    }

    // Avoid self-notifying if other supervisors exist; if the actor is the sole admin, notify them so testing & audit visibility work seamlessly.
    const others = supervisors.filter((s) => s.uid !== collaborator.uid);
    const targets = others.length > 0 ? others : supervisors;

    let title: string;
    let body: string;
    let type: "INFO" | "WARNING" = "INFO";

    if (mode === "SUBTICKET_DRAFT") {
        type = isDraftRecord ? "WARNING" : "INFO";
        title = `Nuevo Subticket ${ticketNumber} (WhatsApp)`;
        body = `${collaborator.name} registró un servicio adicional${parentTicketNumber ? ` vinculado a ${parentTicketNumber}` : ""}${isDraftRecord ? " — requiere validación." : "."}`;
    } else if (mode === "NEW_TICKET_DRAFT") {
        type = isDraftRecord ? "WARNING" : "INFO";
        title = isDraftRecord
            ? `Nuevo Borrador ${ticketNumber} por validar`
            : `Nueva Orden ${ticketNumber} (WhatsApp)`;
        body = `${collaborator.name} registró ${isDraftRecord ? "un borrador de servicio no programado" : "una orden de servicio"} vía WhatsApp${summaryLine ? `: ${summaryLine.slice(0, 120)}` : "."}`;
    } else {
        type = "INFO";
        title = `Reporte técnico en ${ticketNumber} (WhatsApp)`;
        body = `${collaborator.name} envió un informe técnico pendiente de validación${summaryLine ? `: ${summaryLine.slice(0, 120)}` : "."}`;
    }

    const safeDraftSegment = draftKey.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 70);
    await Promise.all(
        targets.map((recipient) =>
            store.saveNotification(recipient.uid, `wa_notif_${safeDraftSegment}`, {
                title,
                body,
                type,
                link: `/tickets/${ticketId}`,
                metadata: {
                    source: "WHATSAPP",
                    mode,
                    ticketId,
                    ticketNumber,
                    draftKey,
                    actorUid: collaborator.uid,
                    actorName: collaborator.name,
                },
            })
        )
    );

    return {
        notifiedCount: targets.length,
        recipientUids: targets.map((t) => t.uid),
    };
}
