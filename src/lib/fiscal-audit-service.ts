import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Purchase, ReceiptAnalysisResult } from "@/types/purchase";
import { DgiiQrParseResult, parseDgiiQrPayload } from "@/components/finance/dgii-qr-scanner";
import { addOperationalCost } from "@/lib/costs-service";
import { inferFiscalDocumentKind } from "@/lib/receipt-extractor";

export interface DuplicateCheckResult {
    isDuplicate: boolean;
    matchType?: "NCF" | "RNC_DATE_TOTAL";
    existingPurchase?: Purchase;
    message?: string;
}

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
        const d = dateVal.toDate ? dateVal.toDate() : new Date(dateVal);
        if (isNaN(d.getTime())) return "";
        return d.toISOString().slice(0, 10);
    } catch {
        return "";
    }
}

/**
 * 1. Detección de Comprobantes Duplicados (Anti-Doble Registro Fiscal)
 * Verifica si un NCF/e-NCF o una combinación exacta de RNC + Fecha + Monto ya existe en Firestore.
 */
export async function checkDuplicatePurchase(params: {
    ncf?: string;
    eNcf?: string;
    rnc?: string;
    date?: string | Date;
    total?: number;
    excludePurchaseId?: string;
}): Promise<DuplicateCheckResult> {
    try {
        const cleanENcf = normalizeCode(params.eNcf);
        const cleanNcf = normalizeCode(params.ncf);
        const targetNcf = cleanENcf || cleanNcf;
        const cleanRnc = normalizeRnc(params.rnc);
        const targetDate = toIsoDateOnly(params.date);
        const targetTotal = Number(params.total || 0);

        const snap = await getDocs(collection(db, "purchases"));
        const allPurchases = snap.docs
            .map(d => ({ id: d.id, ...d.data() } as Purchase))
            .filter(p => !params.excludePurchaseId || p.id !== params.excludePurchaseId);

        // Prioridad 1: Coincidencia exacta por NCF / e-NCF
        if (targetNcf && targetNcf.length >= 9) {
            const matchedByNcf = allPurchases.find(p => {
                const existingCode = normalizeCode(p.eNcf || p.ncf || p.dgiiData?.eNcf || p.dgiiData?.ncf);
                if (!existingCode || existingCode !== targetNcf) return false;
                // Si ambos tienen RNC, verificar que coincidan (o si es e-NCF único)
                const existingRnc = normalizeRnc(p.rnc || p.dgiiData?.rncEmisor);
                if (cleanRnc && existingRnc && cleanRnc !== existingRnc) return false;
                return true;
            });

            if (matchedByNcf) {
                const locationLabel = matchedByNcf.ticketNumber
                    ? `Ticket #${matchedByNcf.ticketNumber}`
                    : "Operación Central (Gastos)";
                return {
                    isDuplicate: true,
                    matchType: "NCF",
                    existingPurchase: matchedByNcf,
                    message: `DUPLICADO DETECTADO: El comprobante ${targetNcf} de "${matchedByNcf.providerName}" por RD$ ${(matchedByNcf.total || 0).toLocaleString()} ya fue registrado en ${locationLabel}.`
                };
            }
        }

        // Prioridad 2: Coincidencia por RNC + Fecha + Monto Total (para recibos sin NCF o con OCR parcial)
        if (cleanRnc.length >= 9 && targetDate && targetTotal > 0) {
            const matchedByCombo = allPurchases.find(p => {
                const existingRnc = normalizeRnc(p.rnc || p.dgiiData?.rncEmisor);
                const existingDate = toIsoDateOnly(p.date || p.createdAt);
                const existingTotal = Number(p.total || 0);
                return (
                    existingRnc === cleanRnc &&
                    existingDate === targetDate &&
                    Math.abs(existingTotal - targetTotal) <= 1.0
                );
            });

            if (matchedByCombo) {
                const locationLabel = matchedByCombo.ticketNumber
                    ? `Ticket #${matchedByCombo.ticketNumber}`
                    : "Operación Central (Gastos)";
                return {
                    isDuplicate: true,
                    matchType: "RNC_DATE_TOTAL",
                    existingPurchase: matchedByCombo,
                    message: `POSIBLE DUPLICADO: Ya existe una compra con el mismo RNC (${cleanRnc}), misma fecha (${targetDate}) y mismo monto (RD$ ${targetTotal.toLocaleString()}) en ${locationLabel}.`
                };
            }
        }

        return { isDuplicate: false };
    } catch (error) {
        console.warn("No se pudo verificar duplicados:", error);
        return { isDuplicate: false };
    }
}

/**
 * 2. Fusión de QR DGII + Foto IA en un Solo Paso
 * Intenta decodificar un código QR de la DGII directamente desde el archivo de imagen subido.
 */
export async function tryDecodeDgiiQrFromImageFile(file: File): Promise<DgiiQrParseResult | null> {
    if (typeof window === "undefined") return null;

    let tempContainer: HTMLDivElement | null = null;
    try {
        const { Html5Qrcode } = await import("html5-qrcode");
        const containerId = `dgii-qr-silent-${Date.now()}`;
        tempContainer = document.createElement("div");
        tempContainer.id = containerId;
        tempContainer.style.position = "fixed";
        tempContainer.style.left = "-9999px";
        tempContainer.style.top = "-9999px";
        tempContainer.style.width = "10px";
        tempContainer.style.height = "10px";
        document.body.appendChild(tempContainer);

        const qr = new Html5Qrcode(containerId);
        const decodedText = await qr.scanFile(file, false);
        const parsed = parseDgiiQrPayload(decodedText);
        if (parsed.isValidDgiiFormat) {
            return parsed;
        }
        return null;
    } catch {
        // Es normal que facturas térmicas tradicionales sin QR fallen aquí silenciosamente
        return null;
    } finally {
        if (tempContainer && tempContainer.parentNode) {
            tempContainer.parentNode.removeChild(tempContainer);
        }
    }
}

function normalizeDgiiDateToIso(rawDate?: string): string | undefined {
    if (!rawDate) return undefined;
    const trimmed = rawDate.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const dmy = trimmed.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (dmy) {
        return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    }
    return undefined;
}

/**
 * Combina los resultados de IA (Gemini) con la lectura exacta del QR DGII si la imagen contenía un código QR.
 */
export function mergeAiWithDgiiQr(
    aiData: ReceiptAnalysisResult,
    qrData: DgiiQrParseResult | null
): ReceiptAnalysisResult & { qrVerified: boolean } {
    if (!qrData || !qrData.isValidDgiiFormat) {
        return { ...aiData, qrVerified: false };
    }

    const rnc = qrData.rncEmisor || aiData.rnc;
    const eNcf = qrData.eNcf || aiData.eNcf;
    const ncf = qrData.ncf || aiData.ncf;
    const securityCode = qrData.securityCode || aiData.securityCode;
    const buyerRnc = qrData.rncComprador || aiData.buyerRnc;
    const isoDate = normalizeDgiiDateToIso(qrData.issueDate) || aiData.date;

    const total = qrData.totalAmount && qrData.totalAmount > 0 ? qrData.totalAmount : aiData.total;
    const tax = qrData.taxAmount !== undefined && qrData.taxAmount >= 0 ? qrData.taxAmount : aiData.tax;
    const extraTaxes = (aiData.propinaLegal || 0) + (aiData.isc || 0) + (aiData.otherTaxes || 0);
    const subtotal = Number(Math.max(0, total - tax - extraTaxes).toFixed(2));

    const documentKind = inferFiscalDocumentKind(eNcf || ncf, aiData.documentKind, securityCode);

    // Ajustar ítems si el total del QR difiere ligeramente del subtotal de IA
    let items = [...(aiData.items || [])];
    if (items.length === 1 && subtotal > 0) {
        const qty = items[0].quantity || 1;
        const unitPrice = Number((subtotal / qty).toFixed(2));
        items[0] = {
            ...items[0],
            unitPrice,
            total: Number((qty * unitPrice).toFixed(2))
        };
    }

    const filteredWarnings = (aiData.warnings || []).filter(
        w => !w.includes("Sin NCF/e-NCF") && !w.includes("Longitud de NCF")
    );

    return {
        ...aiData,
        rnc,
        rncEmisor: rnc,
        eNcf,
        eNCF: eNcf,
        ncf,
        securityCode,
        buyerRnc,
        date: isoDate,
        documentKind,
        subtotal,
        tax,
        total,
        items,
        confidence: "HIGH",
        warnings: filteredWarnings,
        qrVerified: true
    };
}

/**
 * 3. Sincronización Automática de Activos Fijos (CAPEX) con Costos & Rentabilidad
 * Crea automáticamente la cuota de depreciación/amortización mensual en `operational_costs`
 * para que impacte la tarifa por hora técnica en `/admin/costos-rentabilidad`.
 */
export async function registerCapexAmortizationInCostStructure(params: {
    providerName: string;
    assetModel: string;
    serialNumber?: string;
    totalAmount: number;
    estimatedUsefulMonths: number;
    ncf?: string;
    userId: string;
    userName: string;
}): Promise<string | null> {
    try {
        const months = Math.max(1, Number(params.estimatedUsefulMonths) || 36);
        const monthlyQuota = Number((params.totalAmount / months).toFixed(2));
        if (monthlyQuota <= 0) return null;

        const label = params.assetModel || `Activo / Herramienta (${params.providerName})`;
        const costId = await addOperationalCost({
            name: `Amortización CAPEX: ${label}`,
            description: `Depreciación mensual automática (${months} meses) sobre inversión de RD$ ${params.totalAmount.toLocaleString()} en ${params.providerName}${params.ncf ? ` [NCF: ${params.ncf}]` : ""}${params.serialNumber ? ` [S/N: ${params.serialNumber}]` : ""}`,
            amount: monthlyQuota,
            currency: "DOP",
            frequency: "MENSUAL",
            startDate: new Date(),
            categoryId: "Herramientas",
            categoryName: "Herramientas",
            subcategory: "Reposición Menor",
            costCenterId: "cc-almacen",
            costCenterName: "Almacén Central",
            classification: "COMPARTIDO",
            distributionMethod: "POR_FLOTILLA",
            includeInHourlyRate: true,
            isIncludedInOtherCost: false,
            active: true,
            notes: `Generado automáticamente desde registro de compra CAPEX (${months} meses de vida útil).`,
            createdBy: params.userId,
            createdByName: params.userName
        }, {
            id: params.userId,
            name: params.userName,
            email: ""
        });
        return costId;
    } catch (error) {
        console.error("Error registrando amortización CAPEX en Estructura de Costos:", error);
        return null;
    }
}
