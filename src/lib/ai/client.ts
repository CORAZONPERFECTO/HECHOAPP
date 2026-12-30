import { GoogleGenAI } from "@google/genai";

/**
 * Centralized Gemini model registry for HECHOAPP.
 * Uses current Interactions API models (`gemini-helium` default, `gemini-3.5-flash-lite` fast fallback).
 */
export const AI_MODELS = {
    DEFAULT: process.env.GEMINI_MODEL_DEFAULT || "gemini-helium",
    FAST: process.env.GEMINI_MODEL_FAST || "gemini-3.5-flash-lite",
} as const;

export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh";

export type InlineMediaInput =
    | { type: "text"; text: string }
    | { type: "image"; mime_type: string; data: string }
    | { type: "document"; mime_type: string; data: string };

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

export function getGenAIClient(apiKeyOverride?: string): GoogleGenAI {
    const apiKey = apiKeyOverride || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (!apiKey) {
        throw new Error("GEMINI_API_KEY no configurada en el servidor.");
    }
    if (!cachedClient || cachedApiKey !== apiKey) {
        cachedClient = new GoogleGenAI({ apiKey });
        cachedApiKey = apiKey;
    }
    return cachedClient;
}

/**
 * Converts a base64 payload + MIME type into the proper Interactions API content block.
 */
export function buildMediaContent(base64OrDataUrl: string, mimeType: string = "image/jpeg"): InlineMediaInput {
    const cleanBase64 = base64OrDataUrl.replace(/^data:[^;]+;base64,/, "").trim();
    if (mimeType.startsWith("image/")) {
        return {
            type: "image",
            mime_type: mimeType,
            data: cleanBase64,
        };
    }
    return {
        type: "document",
        mime_type: mimeType,
        data: cleanBase64,
    };
}

export interface TextInteractionOptions {
    input: string | InlineMediaInput[];
    systemInstruction?: string;
    model?: string;
    thinkingLevel?: ThinkingLevel;
    json?: boolean;
    jsonSchema?: Record<string, unknown>;
    store?: boolean;
    apiKey?: string;
}

/**
 * Runs a single-turn Interactions API call and returns the generated text.
 */
export async function runInteraction(options: TextInteractionOptions): Promise<string> {
    const ai = getGenAIClient(options.apiKey);
    const model = options.model || AI_MODELS.DEFAULT;

    const interaction = await ai.interactions.create({
        model,
        input: options.input,
        system_instruction: options.systemInstruction,
        store: options.store ?? false,
        generation_config: options.thinkingLevel
            ? { thinking_level: options.thinkingLevel }
            : undefined,
        response_format: options.json
            ? {
                type: "text",
                mime_type: "application/json",
                ...(options.jsonSchema ? { schema: options.jsonSchema } : {}),
            }
            : undefined,
    });

    const text = interaction.output_text;
    if (!text) {
        throw new Error("No se recibió respuesta de texto del modelo de IA.");
    }
    return text;
}

/**
 * Extracts and parses a JSON object or array from model output (tolerating accidental code fences).
 */
export function parseModelJson<T = unknown>(rawText: string): T {
    const cleaned = rawText
        .replace(/```json\s*/gi, "")
        .replace(/```\s*/g, "")
        .trim();

    try {
        return JSON.parse(cleaned) as T;
    } catch {
        const objStart = cleaned.indexOf("{");
        const objEnd = cleaned.lastIndexOf("}");
        const arrStart = cleaned.indexOf("[");
        const arrEnd = cleaned.lastIndexOf("]");

        const hasArr = arrStart !== -1 && arrEnd > arrStart;
        const hasObj = objStart !== -1 && objEnd > objStart;

        if (hasArr && (!hasObj || arrStart < objStart)) {
            return JSON.parse(cleaned.slice(arrStart, arrEnd + 1)) as T;
        }
        if (hasObj) {
            return JSON.parse(cleaned.slice(objStart, objEnd + 1)) as T;
        }
        throw new Error("La respuesta del modelo no contiene JSON válido.");
    }
}
