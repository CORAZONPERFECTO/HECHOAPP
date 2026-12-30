import { MetaSendResult, WhatsappListSection, WhatsappReplyButton } from "./types";

export const META_GRAPH_API_VERSION = "v22.0";
const REQUEST_TIMEOUT_MS = 10_000;
export const META_MAX_LIST_ROWS = 10;

export interface MetaClientConfig {
    accessToken: string;
    phoneNumberId: string;
}

async function postToMetaMessages(
    config: MetaClientConfig,
    payload: Record<string, unknown>
): Promise<MetaSendResult> {
    if (!config.accessToken || !config.phoneNumberId) {
        return { ok: false, error: "Missing Meta WhatsApp accessToken or phoneNumberId" };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
        const url = `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${config.phoneNumberId}/messages`;
        const response = await fetch(url, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${config.accessToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                messaging_product: "whatsapp",
                recipient_type: "individual",
                ...payload,
            }),
            signal: controller.signal,
        });

        const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (!response.ok) {
            const errObj = data.error as Record<string, unknown> | undefined;
            const errMsg = typeof errObj?.message === "string"
                ? errObj.message
                : `Meta Graph API HTTP ${response.status}`;
            return { ok: false, statusCode: response.status, error: errMsg };
        }

        const messages = Array.isArray(data.messages) ? data.messages : [];
        const firstId = typeof (messages[0] as Record<string, unknown> | undefined)?.id === "string"
            ? String((messages[0] as Record<string, unknown>).id)
            : undefined;

        return { ok: true, statusCode: response.status, messageId: firstId };
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Network error calling Meta Graph API";
        return { ok: false, error: message };
    } finally {
        clearTimeout(timeout);
    }
}

/**
 * Clamps interactive list sections and rows to Meta Cloud API hard limits
 * (max 10 rows total, section title <= 24, row title <= 24, row description <= 72).
 */
export function sanitizeWhatsappListSections(sections: WhatsappListSection[]): WhatsappListSection[] {
    let remaining = META_MAX_LIST_ROWS;
    const sanitized: WhatsappListSection[] = [];

    for (const section of sections) {
        if (remaining <= 0) break;
        const rows = section.rows.slice(0, remaining).map((row) => ({
            id: row.id.slice(0, 200),
            title: row.title.trim().slice(0, 24) || "Opción",
            ...(row.description ? { description: row.description.trim().slice(0, 72) } : {}),
        }));
        if (rows.length > 0) {
            sanitized.push({
                title: section.title.trim().slice(0, 24) || "Opciones",
                rows,
            });
            remaining -= rows.length;
        }
    }

    return sanitized;
}

/**
 * Sends a plain text WhatsApp message within an open 24h service window.
 */
export async function sendWhatsappText(
    config: MetaClientConfig,
    to: string,
    body: string
): Promise<MetaSendResult> {
    return postToMetaMessages(config, {
        to,
        type: "text",
        text: {
            preview_url: false,
            body: body.slice(0, 4096),
        },
    });
}

/**
 * Sends a WhatsApp Interactive Reply Buttons message (max 3 buttons, titles trimmed to Meta's 20-char cap).
 */
export async function sendWhatsappButtons(
    config: MetaClientConfig,
    to: string,
    bodyText: string,
    buttons: WhatsappReplyButton[],
    footerText?: string
): Promise<MetaSendResult> {
    const safeButtons = buttons.slice(0, 3).map((btn) => ({
        type: "reply",
        reply: {
            id: btn.id.slice(0, 256),
            title: btn.title.trim().slice(0, 20),
        },
    }));

    return postToMetaMessages(config, {
        to,
        type: "interactive",
        interactive: {
            type: "button",
            body: { text: bodyText.slice(0, 1024) },
            ...(footerText ? { footer: { text: footerText.slice(0, 60) } } : {}),
            action: { buttons: safeButtons },
        },
    });
}

/**
 * Sends a WhatsApp Interactive List message (up to 10 selectable rows grouped in sections).
 */
export async function sendWhatsappList(
    config: MetaClientConfig,
    to: string,
    options: {
        headerText?: string;
        bodyText: string;
        footerText?: string;
        buttonText: string;
        sections: WhatsappListSection[];
    }
): Promise<MetaSendResult> {
    const safeSections = sanitizeWhatsappListSections(options.sections);
    if (safeSections.length === 0) {
        return sendWhatsappText(config, to, options.bodyText);
    }

    return postToMetaMessages(config, {
        to,
        type: "interactive",
        interactive: {
            type: "list",
            ...(options.headerText
                ? { header: { type: "text", text: options.headerText.trim().slice(0, 60) } }
                : {}),
            body: { text: options.bodyText.slice(0, 1024) },
            ...(options.footerText ? { footer: { text: options.footerText.trim().slice(0, 60) } } : {}),
            action: {
                button: options.buttonText.trim().slice(0, 20) || "Ver opciones",
                sections: safeSections,
            },
        },
    });
}
