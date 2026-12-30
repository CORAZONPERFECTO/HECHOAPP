import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/server-auth";
import { runInteraction } from "@/lib/ai/client";

export const runtime = "nodejs";

export async function POST(req: Request) {
    try {
        const authz = await requireAuth(req);
        if (!authz.ok) return authz.response;

        const { prompt, systemInstruction } = await req.json();

        if (!prompt) {
            return NextResponse.json({ error: "Prompt is required" }, { status: 400 });
        }

        const text = await runInteraction({
            input: String(prompt),
            systemInstruction: systemInstruction ? String(systemInstruction) : undefined,
            thinkingLevel: "low",
        });

        return NextResponse.json({ result: text });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Internal Server Error";
        console.error("Vertex (Gemini Interactions) Error:", error);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
