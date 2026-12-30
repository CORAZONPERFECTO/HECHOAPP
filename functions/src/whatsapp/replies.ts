import { WhatsappInboxDocument, WhatsappReplyButton } from "./types";

export interface Phase1ReplyPayload {
    body: string;
    buttons: WhatsappReplyButton[];
}

/**
 * Pure reply builder for Phase 1 connectivity testing (text + interactive reply buttons).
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
