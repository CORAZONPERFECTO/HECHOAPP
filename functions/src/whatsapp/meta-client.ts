import { MetaSendResult, WhatsappReplyButton } from "./types";

export const META_GRAPH_API_VERSION = "v22.0";
const REQUEST_TIMEOUT_MS = 10_000;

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
