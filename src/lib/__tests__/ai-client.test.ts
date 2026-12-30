import { describe, expect, it } from "vitest";
import { buildMediaContent, parseModelJson } from "@/lib/ai/client";

describe("AI client utilities", () => {
    describe("parseModelJson", () => {
        it("parses clean JSON objects and arrays", () => {
            expect(parseModelJson<{ ok: boolean }>('{"ok": true}')).toEqual({ ok: true });
            expect(parseModelJson<number[]>("[1, 2, 3]")).toEqual([1, 2, 3]);
        });

        it("strips markdown json fences cleanly", () => {
            const raw = "```json\n{\"provider\": \"OCHOA\", \"total\": 1500}\n```";
            expect(parseModelJson(raw)).toEqual({ provider: "OCHOA", total: 1500 });
        });

        it("extracts JSON object or array wrapped in prose", () => {
            const rawObj = 'Aquí tienes el resultado:\n{"status": "NORMAL", "confidence": "HIGH"}\nFin.';
            expect(parseModelJson(rawObj)).toEqual({ status: "NORMAL", confidence: "HIGH" });

            const rawArr = 'Errores detectados:\n[{"codigo": "E1"}]\nListo.';
            expect(parseModelJson(rawArr)).toEqual([{ codigo: "E1" }]);
        });

        it("throws on completely invalid JSON", () => {
            expect(() => parseModelJson("not json at all")).toThrow();
        });
    });

    describe("buildMediaContent", () => {
        it("builds image content and strips data URL prefixes", () => {
            const block = buildMediaContent("data:image/png;base64,AAAA123", "image/png");
            expect(block).toEqual({
                type: "image",
                mime_type: "image/png",
                data: "AAAA123",
            });
        });

        it("builds document content for PDFs", () => {
            const block = buildMediaContent("JVBERi0xLjQ=", "application/pdf");
            expect(block).toEqual({
                type: "document",
                mime_type: "application/pdf",
                data: "JVBERi0xLjQ=",
            });
        });
    });
});
