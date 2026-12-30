import { GoogleGenAI } from "@google/genai";

const PROJECT_ID = process.env.GCP_PROJECT_ID || "hecho-srl-free";
const LOCATION = process.env.GCP_LOCATION || "us-central1";
const MODEL_NAME = process.env.GEMINI_MODEL_DEFAULT || "gemini-helium";

export interface AIQuoteRecommendation {
    diagnosis: string;
    parts: { name: string; estimatedNativePrice: number }[];
    laborCost: number;
    recommendedTotal: number;
    confidence: number;
    reasoning: string;
}

function getClient(): { ai: GoogleGenAI; isVertex: boolean } {
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (apiKey) {
        return { ai: new GoogleGenAI({ apiKey }), isVertex: false };
    }
    return {
        ai: new GoogleGenAI({ vertexai: true, project: PROJECT_ID, location: LOCATION }),
        isVertex: true,
    };
}

function extractJsonObject(raw: string): string {
    const cleaned = raw.replace(/```json\s*/gi, "").replace(/```\s*/g, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    return start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
}

export async function analyzeEvidenceAndDraftQuote(
    imageUrl: string,
    ticketContext?: any
): Promise<AIQuoteRecommendation> {
    try {
        const prompt = `
        You are an HVAC Expert Technician Agent.
        Analyze the provided image (evidence of a failure).

        Context:
        Ticket Description: ${ticketContext?.description || "No description provided"}
        Ticket Title: ${ticketContext?.title || "Service Ticket"}

        Task:
        1. Identify the HVAC component / failure visible in the image.
        2. Propose a repair quote including necessary parts and labor.
        3. Output strict JSON format.

        Pricing Guidelines (Dominican Peso - DOP):
        - Capacitor: 1500-2500
        - Contactor: 1200-2000
        - Fan Motor: 3500-6000
        - Compressor: 12000-25000
        - Gas Leak Repair + Refill: 4500-8000
        - Maintenance (Cleaning): 2500-4000
        - Labor (Generic): 2000-5000 depending on complexity

        Output JSON Schema:
        {
            "diagnosis": "Short summary of what is wrong",
            "parts": [
                { "name": "Part Name", "estimatedNativePrice": 1234 }
            ],
            "laborCost": 5678,
            "recommendedTotal": 9999,
            "confidence": 0.95,
            "reasoning": "Explanation of why this price/diagnosis was chosen"
        }
        `;

        const { ai, isVertex } = getClient();
        let responseText = "";

        if (!isVertex) {
            const input: Array<
                { type: "text"; text: string } | { type: "image"; uri: string; mime_type: string }
            > = [{ type: "text", text: prompt }];

            if (imageUrl) {
                input.push({
                    type: "image",
                    uri: imageUrl,
                    mime_type: "image/jpeg",
                });
            }

            const interaction = await ai.interactions.create({
                model: MODEL_NAME,
                input,
                store: false,
                generation_config: { thinking_level: "low" },
                response_format: {
                    type: "text",
                    mime_type: "application/json",
                },
            });

            responseText = interaction.output_text || "";
        } else {
            const parts: Array<{ text: string } | { fileData: { mimeType: string; fileUri: string } }> = [
                { text: prompt },
            ];
            if (imageUrl) {
                parts.push({
                    fileData: {
                        mimeType: "image/jpeg",
                        fileUri: imageUrl,
                    },
                });
            }

            const result = await ai.models.generateContent({
                model: MODEL_NAME,
                contents: [{ role: "user", parts }],
                config: {
                    responseMimeType: "application/json",
                },
            });

            responseText = result.text || "";
        }

        if (!responseText) throw new Error("No response from AI");

        return JSON.parse(extractJsonObject(responseText)) as AIQuoteRecommendation;
    } catch (error) {
        console.error("AI Quote Generation Error:", error);
        return {
            diagnosis: "AI Diagnosis Failed",
            parts: [],
            laborCost: 0,
            recommendedTotal: 0,
            confidence: 0,
            reasoning: "Error interacting with Gemini AI",
        };
    }
}
