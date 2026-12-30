import { GoogleGenAI } from "@google/genai";
import fs from "fs";
import path from "path";

const envPath = path.resolve(process.cwd(), ".env.local");
const env: Record<string, string> = {};

if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, "utf-8");
    envContent.split(/\r?\n/).forEach((line) => {
        if (line.trim().startsWith("#") || !line.includes("=")) return;
        const firstEq = line.indexOf("=");
        const key = line.substring(0, firstEq).trim();
        let value = line.substring(firstEq + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        env[key] = value;
    });
}

async function testGemini() {
    const apiKey = env.GEMINI_API_KEY || process.env.GEMINI_API_KEY;
    if (!apiKey) {
        console.error("❌ Missing GEMINI_API_KEY in .env.local or environment");
        return;
    }

    const ai = new GoogleGenAI({ apiKey });
    const modelsToTry = ["gemini-helium", "gemini-3.5-flash-lite"];

    for (const model of modelsToTry) {
        console.log(`\nTesting model: ${model}...`);
        try {
            const interaction = await ai.interactions.create({
                model,
                input: "Reply with: Hello from HECHOAPP",
                store: false,
            });
            console.log(`✅ Success with ${model}! Response: ${interaction.output_text}`);
            return;
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            console.log(`❌ Failed with ${model}: ${msg}`);
        }
    }
    console.error("\n❌ All models failed.");
}

testGemini();
