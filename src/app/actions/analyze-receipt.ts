"use server";

import { requireAuthToken } from "@/lib/server-auth";
import { analyzeReceiptBuffer } from "@/lib/receipt-extractor";
import { ReceiptAnalysisResult } from "@/types/purchase";

/**
 * Server Action: Analyze Receipt / Invoice / Expense Image via Gemini API
 * Extracts Dominican fiscal data (NCF/e-NCF, RNC, ITBIS, Propina Legal, ISC),
 * classifies ExpenseType (OPEX_TICKET, COMBUSTIBLE, CAPEX_EQUIPO, OPEX_GENERAL),
 * CostCategory, DGII 606 code, and line items.
 */
export async function analyzeReceiptAction(formData: FormData): Promise<{
    success: boolean;
    data?: ReceiptAnalysisResult;
    error?: string;
}> {
    try {
        const authz = await requireAuthToken(formData.get("idToken") as string | null);
        if (!authz.ok) return { success: false, error: "No autorizado." };

        const file = formData.get("file") as File | null;
        if (!file) {
            return { success: false, error: "No se proporcionó ningún archivo" };
        }

        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            return { success: false, error: "GEMINI_API_KEY no configurada en el servidor" };
        }

        const arrayBuffer = await file.arrayBuffer();
        const base64 = Buffer.from(arrayBuffer).toString("base64");
        const mimeType = file.type || "image/jpeg";

        return await analyzeReceiptBuffer({ base64, mimeType, apiKey });
    } catch (error: any) {
        console.error("analyzeReceiptAction error:", error);
        return { success: false, error: error.message || "Error analizando la imagen" };
    }
}
