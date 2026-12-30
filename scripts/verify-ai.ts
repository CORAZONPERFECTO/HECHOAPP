import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";

dotenv.config({ path: ".env.local" });

async function verify() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        console.error("Missing GEMINI_API_KEY in .env.local");
        process.exit(1);
    }

    try {
        const ai = new GoogleGenAI({ apiKey });
        const interaction = await ai.interactions.create({
            model: "gemini-helium",
            input: "Say 'System Operational'",
            store: false,
        });

        console.log("\n--- RESULT ---");
        console.log("Response:", interaction.output_text);
        console.log("Status: SUCCESS");
    } catch (error: unknown) {
        console.error("\n--- FAILED ---");
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    }
}

verify();
