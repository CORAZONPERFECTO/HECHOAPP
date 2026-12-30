import { NextRequest, NextResponse } from "next/server";
import * as admin from "firebase-admin";
import { getAdminApp, requireAuth, STAFF_ROLES } from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function normalizeCode(val?: string | null): string {
    return (val || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase().trim();
}

function normalizeRnc(val?: string | null): string {
    return (val || "").replace(/[^0-9]/g, "").trim();
}

function toIsoDateOnly(dateVal: any): string {
    if (!dateVal) return "";
    try {
        if (typeof dateVal === "string" && /^\d{4}-\d{2}-\d{2}/.test(dateVal)) {
            return dateVal.slice(0, 10);
        }
        const d = typeof dateVal?.toDate === "function" ? dateVal.toDate() : new Date(dateVal);
        if (isNaN(d.getTime())) return "";
        return d.toISOString().slice(0, 10);
    } catch {
        return "";
    }
}

/**
 * Checks whether a purchase with the same NCF/e-NCF (or RNC + date + total) already exists.
 * Runs via Admin SDK so field technicians can verify duplicates without needing global read access to `purchases`.
 */
export async function POST(req: NextRequest) {
    try {
        const authz = await requireAuth(req, STAFF_ROLES);
        if (!authz.ok) return authz.response;

        const { ncf, eNcf, providerName, rnc, date, total, excludePurchaseId } = await req.json();

        const cleanProvider = typeof providerName === "string" ? providerName.trim() : "";
        const cleanNcf = normalizeCode(ncf);
        const cleanENcf = normalizeCode(eNcf);
        const targetNcf = cleanENcf || cleanNcf;
        const cleanRnc = normalizeRnc(rnc);
        const targetDate = toIsoDateOnly(date);
        const targetTotal = Number(total || 0);

        if (!targetNcf && !(cleanRnc.length >= 9 && targetDate && targetTotal > 0)) {
            return NextResponse.json({ duplicate: false, isDuplicate: false });
        }

        const db = admin.firestore(getAdminApp());

        const isExcluded = (docId: string) => Boolean(excludePurchaseId && docId === excludePurchaseId);

        const formatMatch = (
            docSnap: admin.firestore.QueryDocumentSnapshot,
            matchType: "NCF" | "RNC_DATE_TOTAL",
            field: "ncf" | "eNcf" | "combo",
            code: string
        ) => {
            const p = docSnap.data();
            const locationLabel = p.ticketNumber ? `Ticket #${p.ticketNumber}` : "Operación Central (Gastos)";
            const message =
                matchType === "NCF"
                    ? `DUPLICADO DETECTADO: El comprobante ${code} de "${p.providerName || cleanProvider}" por RD$ ${Number(p.total || 0).toLocaleString()} ya fue registrado en ${locationLabel}.`
                    : `POSIBLE DUPLICADO: Ya existe una compra con el mismo RNC (${cleanRnc}), misma fecha (${targetDate}) y mismo monto (RD$ ${targetTotal.toLocaleString()}) en ${locationLabel}.`;

            return NextResponse.json({
                duplicate: true,
                isDuplicate: true,
                matchType,
                field,
                code,
                message,
                existingSummary: {
                    id: docSnap.id,
                    providerName: p.providerName || "",
                    total: Number(p.total || 0),
                    ticketNumber: p.ticketNumber || null,
                },
            });
        };

        // Priority 1: Exact e-NCF / NCF match
        if (cleanENcf.length >= 9) {
            const snap = await db.collection("purchases").where("eNcf", "==", cleanENcf).limit(5).get();
            const hit = snap.docs.find((d) => {
                if (isExcluded(d.id)) return false;
                const existingRnc = normalizeRnc(d.data().rnc || d.data().dgiiData?.rncEmisor);
                if (cleanRnc && existingRnc && cleanRnc !== existingRnc) return false;
                return true;
            });
            if (hit) return formatMatch(hit, "NCF", "eNcf", cleanENcf);
        }

        if (cleanNcf.length >= 9) {
            const snap = await db.collection("purchases").where("ncf", "==", cleanNcf).limit(5).get();
            const hit = snap.docs.find((d) => {
                if (isExcluded(d.id)) return false;
                const existingRnc = normalizeRnc(d.data().rnc || d.data().dgiiData?.rncEmisor);
                if (cleanRnc && existingRnc && cleanRnc !== existingRnc) return false;
                if (cleanProvider && d.data().providerName && !cleanRnc) {
                    return String(d.data().providerName).trim().toLowerCase() === cleanProvider.toLowerCase();
                }
                return true;
            });
            if (hit) return formatMatch(hit, "NCF", "ncf", cleanNcf);
        }

        // Priority 2: RNC + Date + Total combo match
        if (cleanRnc.length >= 9 && targetDate && targetTotal > 0) {
            const snap = await db.collection("purchases").where("rnc", "==", cleanRnc).limit(100).get();
            const hit = snap.docs.find((d) => {
                if (isExcluded(d.id)) return false;
                const p = d.data();
                const existingDate = toIsoDateOnly(p.date || p.createdAt);
                const existingTotal = Number(p.total || 0);
                return existingDate === targetDate && Math.abs(existingTotal - targetTotal) <= 1.0;
            });
            if (hit) return formatMatch(hit, "RNC_DATE_TOTAL", "combo", cleanRnc);
        }

        return NextResponse.json({ duplicate: false, isDuplicate: false });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Error checking duplicate receipt";
        console.error("Error in /api/purchases/check-duplicate:", error);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
