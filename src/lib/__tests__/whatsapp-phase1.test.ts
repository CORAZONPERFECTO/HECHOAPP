import * as crypto from "crypto";
import { describe, expect, it } from "vitest";
import {
    normalizePhoneE164,
    parseMetaWebhookPayload,
    safeTokenEquals,
    verifyMetaSignature,
} from "../../../functions/src/whatsapp/security";
import { enqueueInboundMessage, InboxStore } from "../../../functions/src/whatsapp/inbox";
import { buildPhase1Reply } from "../../../functions/src/whatsapp/replies";
import type { WhatsappInboxDocument } from "../../../functions/src/whatsapp/types";

function signBody(body: string, secret: string): string {
    const hex = crypto.createHmac("sha256", secret).update(Buffer.from(body, "utf8")).digest("hex");
    return `sha256=${hex}`;
}

describe("WhatsApp Ops — Phase 1 Connectivity", () => {
    describe("verifyMetaSignature & safeTokenEquals", () => {
        const secret = "test-meta-app-secret-123";
        const rawBody = JSON.stringify({ object: "whatsapp_business_account", entry: [] });

        it("accepts a valid HMAC-SHA256 signature over raw bytes", () => {
            const sig = signBody(rawBody, secret);
            expect(verifyMetaSignature(Buffer.from(rawBody, "utf8"), sig, secret)).toBe(true);
        });

        it("rejects tampered body, wrong secret, missing header, or malformed prefix", () => {
            const sig = signBody(rawBody, secret);
            expect(verifyMetaSignature(Buffer.from(rawBody + " ", "utf8"), sig, secret)).toBe(false);
            expect(verifyMetaSignature(Buffer.from(rawBody, "utf8"), sig, "wrong-secret")).toBe(false);
            expect(verifyMetaSignature(Buffer.from(rawBody, "utf8"), undefined, secret)).toBe(false);
            expect(verifyMetaSignature(Buffer.from(rawBody, "utf8"), "sha1=deadbeef", secret)).toBe(false);
        });

        it("compares verify tokens safely", () => {
            expect(safeTokenEquals("my-secret-token", "my-secret-token")).toBe(true);
            expect(safeTokenEquals("my-secret-token", "other-token")).toBe(false);
            expect(safeTokenEquals("", "my-secret-token")).toBe(false);
        });
    });

    describe("normalizePhoneE164", () => {
        it("normalizes Dominican Republic 809/829/849 numbers to E.164 digits without '+'", () => {
            expect(normalizePhoneE164("809-555-1234")).toBe("18095551234");
            expect(normalizePhoneE164("(829) 555-6789")).toBe("18295556789");
            expect(normalizePhoneE164("+1 849 555 0000")).toBe("18495550000");
            expect(normalizePhoneE164("18095551234")).toBe("18095551234");
        });

        it("rejects empty or too-short phone strings", () => {
            expect(normalizePhoneE164("")).toBeNull();
            expect(normalizePhoneE164("12345")).toBeNull();
            expect(normalizePhoneE164(null)).toBeNull();
        });
    });

    describe("parseMetaWebhookPayload", () => {
        it("extracts text messages and interactive button replies while ignoring delivery statuses", () => {
            const payload = {
                object: "whatsapp_business_account",
                entry: [
                    {
                        id: "WABA_1",
                        changes: [
                            {
                                field: "messages",
                                value: {
                                    metadata: {
                                        phone_number_id: "100200300",
                                        display_phone_number: "+1 555-0100",
                                    },
                                    contacts: [{ wa_id: "18095551234", profile: { name: "Carlos Técnico" } }],
                                    messages: [
                                        {
                                            id: "wamid.TXT001",
                                            from: "18095551234",
                                            timestamp: "1735560000",
                                            type: "text",
                                            text: { body: "Estoy en Villa 12 revisando un liqueo" },
                                        },
                                        {
                                            id: "wamid.BTN002",
                                            from: "18095551234",
                                            timestamp: "1735560010",
                                            type: "interactive",
                                            interactive: {
                                                type: "button_reply",
                                                button_reply: { id: "phase1_status", title: "Probar estado" },
                                            },
                                        },
                                    ],
                                },
                            },
                            {
                                field: "messages",
                                value: {
                                    metadata: { phone_number_id: "100200300" },
                                    statuses: [{ id: "wamid.OUT999", status: "delivered" }],
                                },
                            },
                        ],
                    },
                ],
            };

            const parsed = parseMetaWebhookPayload(payload);
            expect(parsed).toHaveLength(2);
            expect(parsed[0]).toMatchObject({
                wamid: "wamid.TXT001",
                from: "18095551234",
                contactName: "Carlos Técnico",
                phoneNumberId: "100200300",
                type: "text",
                text: "Estoy en Villa 12 revisando un liqueo",
            });
            expect(parsed[1]).toMatchObject({
                wamid: "wamid.BTN002",
                type: "interactive",
                interactiveReplyId: "phase1_status",
                interactiveReplyTitle: "Probar estado",
            });
        });

        it("returns empty list for non-WhatsApp payloads", () => {
            expect(parseMetaWebhookPayload({ object: "page", entry: [] })).toEqual([]);
            expect(parseMetaWebhookPayload(null)).toEqual([]);
        });
    });

    describe("enqueueInboundMessage idempotency", () => {
        it("enqueues a wamid once and silently ignores duplicate retries from Meta", async () => {
            const docs = new Map<string, WhatsappInboxDocument>();
            const logs: Record<string, unknown>[] = [];

            const mockStore: InboxStore = {
                async createInboxDoc(wamid, data) {
                    if (docs.has(wamid)) {
                        const err = new Error("6 ALREADY_EXISTS: Document already exists") as Error & { code: number };
                        err.code = 6;
                        throw err;
                    }
                    docs.set(wamid, data);
                },
                async addAuditLog(entry) {
                    logs.push(entry);
                },
            };

            const sampleMsg = {
                wamid: "wamid.DUP123",
                from: "18095551234",
                contactName: "Juan",
                phoneNumberId: "100200300",
                displayPhoneNumber: "+1 555-0100",
                type: "text" as const,
                text: "Hola",
                interactiveReplyId: null,
                interactiveReplyTitle: null,
                mediaId: null,
                mediaMimeType: null,
                timestampEpochSec: 1735560000,
            };

            const first = await enqueueInboundMessage(mockStore, sampleMsg, "SERVER_TS" as any);
            const second = await enqueueInboundMessage(mockStore, sampleMsg, "SERVER_TS" as any);

            expect(first).toEqual({ enqueued: true, duplicate: false, wamid: "wamid.DUP123" });
            expect(second).toEqual({ enqueued: false, duplicate: true, wamid: "wamid.DUP123" });
            expect(docs.size).toBe(1);
            expect(logs.map((l) => l.event)).toEqual(["MESSAGE_QUEUED", "DUPLICATE_IGNORED"]);
        });
    });

    describe("buildPhase1Reply", () => {
        it("builds welcome reply with 2 interactive buttons for text messages", () => {
            const reply = buildPhase1Reply({
                type: "text",
                text: "Hola prueba",
                interactiveReplyId: null,
                contactName: "Luis",
            });
            expect(reply.body).toContain("Hola Luis");
            expect(reply.body).toContain("Hola prueba");
            expect(reply.buttons).toHaveLength(2);
        });

        it("handles phase1_status and phase1_help button callbacks", () => {
            const statusReply = buildPhase1Reply({
                type: "interactive",
                text: "Probar estado",
                interactiveReplyId: "phase1_status",
                contactName: "Luis",
            });
            expect(statusReply.body).toContain("Conectividad Activa (Fase 1)");

            const helpReply = buildPhase1Reply({
                type: "interactive",
                text: "Ver ayuda",
                interactiveReplyId: "phase1_help",
                contactName: "Luis",
            });
            expect(helpReply.body).toContain("Modo Prueba — Fase 1");
        });
    });
});
