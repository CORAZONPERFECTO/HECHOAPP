import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/server-auth";
import {
    runInteraction,
    buildMediaContent,
    parseModelJson,
    InlineMediaInput,
} from "@/lib/ai/client";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
    try {
        const authz = await requireAuth(req);
        if (!authz.ok) return authz.response;

        const formData = await req.formData();
        const brand = formData.get("brand") as string;
        const model = (formData.get("model") as string) || "General";
        const photos = formData.getAll("photos") as File[];

        if (!photos || photos.length === 0) {
            return NextResponse.json({ error: "No photos provided" }, { status: 400 });
        }

        const inputs: InlineMediaInput[] = [
            {
                type: "text",
                text: `Analyze these images of Air Conditioner error code tables.
            Brand: ${brand}
            Model: ${model}

            Extract all error codes and return a JSON array with this structure:
            [
              {
                "codigo": "E1",
                "nombre_error": "Communication Error",
                "descripcion": "Details about the error...",
                "causa": "Probable cause...",
                "solucion": "Recommended solution..."
              }
            ]

            Important:
            1. Transcribe codes exactly as seen.
            2. Translate descriptions and solutions to Technical Spanish (Español Neutro).
            3. If a column is missing (e.g. solution), try to infer it from standard AC knowledge or leave empty.
            4. Return ONLY the valid JSON array, no markdown blocks.`,
            },
        ];

        for (const photo of photos) {
            const buffer = Buffer.from(await photo.arrayBuffer());
            const base64 = buffer.toString("base64");
            inputs.push(buildMediaContent(base64, photo.type || "image/jpeg"));
        }

        const text = await runInteraction({
            input: inputs,
            json: true,
            thinkingLevel: "low",
        });

        let extractedErrors: unknown[] = [];
        try {
            extractedErrors = parseModelJson<unknown[]>(text);
        } catch (e) {
            console.error("JSON Parse Error", e, text);
            return NextResponse.json({ error: "Failed to parse AI response", raw: text }, { status: 500 });
        }

        return NextResponse.json({
            success: true,
            data: extractedErrors,
            raw: text,
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Internal Server Error";
        console.error("API Error:", error);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
