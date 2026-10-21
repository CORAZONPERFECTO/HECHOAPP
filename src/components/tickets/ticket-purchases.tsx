"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch-ui";
import {
    Loader2,
    Camera,
    Receipt,
    CheckCircle2,
    Plus,
    AlertCircle,
    Trash2,
    ShoppingCart,
    Printer,
    DollarSign,
    Package,
    Coffee,
    QrCode,
    TrendingUp,
    ShieldAlert,
    Sparkles
} from "lucide-react";
import {
    CostCategoryCode,
    DGII_606_CATEGORIES,
    Dgii606TaxType,
    ExpenseType,
    FISCAL_DOCUMENT_LABELS,
    FiscalDocumentKind,
    Purchase,
    PurchaseItem
} from "@/types/purchase";
import { registerPurchase, getPurchasesByTicket } from "@/lib/purchase-service";
import { db, storage, auth } from "@/lib/firebase";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { doc, getDoc, updateDoc, Timestamp } from "firebase/firestore";
import { InventoryProduct, InventoryLocation } from "@/types/inventory";
import { getProducts, getLocations } from "@/lib/inventory-service";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { useOfflineSync } from "@/hooks/use-offline-sync";
import { validateRNCorCedula, validateENCF, validateNCF } from "@/lib/dominican-val";
import { ReceiptPrintModal } from "@/components/finance/receipt-print-modal";
import {
    checkDuplicatePurchase,
    mergeAiWithDgiiQr,
    registerCapexAmortizationInCostStructure,
    tryDecodeDgiiQrFromImageFile
} from "@/lib/fiscal-audit-service";
import { Ticket } from "@/types/tickets";

// Keywords for auto-classification
const KW_INVENTORY = ['cobre', 'tubo', 'gas', 'r410', 'alambre', 'breaker', 'tornillo', 'cinta', 'varilla', 'capacit', 'soldadura', 'filtro', 'compresor', 'valvula'];
const KW_EXPENSE = ['comida', 'almuerzo', 'desayuno', 'cena', 'gasolina', 'combustible', 'parqueo', 'peaje', 'transporte', 'uber', 'taxi', 'propina', 'agua', 'refresco', 'hielo'];

interface TicketPurchasesProps {
    ticketId: string;
    ticketNumber?: string;
    currentUserRole?: string;
    userId?: string; // We need this for createdBy
}

export function TicketPurchases({ ticketId, ticketNumber, currentUserRole, userId }: TicketPurchasesProps) {
    const [purchases, setPurchases] = useState<Purchase[]>([]);
    const [ticketDoc, setTicketDoc] = useState<Ticket | null>(null);
    const [editingRevenue, setEditingRevenue] = useState(false);
    const [revenueInput, setRevenueInput] = useState<string>("");
    const [savingRevenue, setSavingRevenue] = useState(false);
    const [loading, setLoading] = useState(true);
    const [isDialogOpen, setIsDialogOpen] = useState(false);
    const [selectedPurchaseForPrint, setSelectedPurchaseForPrint] = useState<Purchase | null>(null);
    const { isOnline, queuePurchaseCreation } = useOfflineSync();

    // Form State
    const [step, setStep] = useState<1 | 2>(1); // 1: Upload, 2: Review
    const [analyzing, setAnalyzing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [file, setFile] = useState<File | null>(null);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [duplicateAlert, setDuplicateAlert] = useState<string | null>(null);

    // Purchase Data
    const [formData, setFormData] = useState({
        providerName: "",
        rnc: "",
        ncf: "",
        eNcf: "",
        securityCode: "",
        documentKind: "ECF_CREDITO_FISCAL" as FiscalDocumentKind,
        expenseType: "OPEX_TICKET" as ExpenseType,
        costCategory: "MATERIALES_DIRECTOS" as CostCategoryCode,
        costSubcategory: "Materiales e Insumos HVAC",
        dgiiTaxType: "09" as Dgii606TaxType,
        buyerRnc: "131947532",
        buyerName: "HECHO SRL",
        status: "ACEPTADA",
        date: new Date().toISOString().split('T')[0],
        currency: "DOP" as "DOP" | "USD",
        tax: 0,
        propinaLegal: 0,
        isc: 0,
        otherTaxes: 0,
        discount: 0,
        total: 0,
        manualTotal: 0,       // ← Total ingresado manualmente por el técnico
        useManualTotal: false, // ← Si true, omite el cálculo de items y usa manualTotal
        items: [] as PurchaseItem[],
        paymentMethod: "CASH" as "CASH" | "CARD" | "TRANSFER",
        addToInventory: false,
        targetLocationId: "",
        vehiclePlate: "",
        fuelGallons: 0,
        odometerKm: 0,
        assetCategory: "HVAC_EQUIPMENT" as "HVAC_EQUIPMENT" | "HEAVY_TOOL" | "VEHICLE" | "OFFICE_TECH",
        assetModel: "",
        serialNumber: "",
        estimatedUsefulMonths: 60,
        syncCapexToCostStructure: true,
        qrVerified: false,
        confidence: "HIGH" as "HIGH" | "MEDIUM" | "LOW",
        warnings: [] as string[],
        summaryNotes: ""
    });

    // Catalog Data (for matching)
    const [products, setProducts] = useState<InventoryProduct[]>([]);
    const [locations, setLocations] = useState<InventoryLocation[]>([]);

    useEffect(() => {
        loadData();
    }, [ticketId]);

    const loadData = async () => {
        try {
            const [pData, prodData, locData, tSnap] = await Promise.all([
                getPurchasesByTicket(ticketId),
                getProducts(),
                getLocations(),
                getDoc(doc(db, "tickets", ticketId)).catch(() => null)
            ]);
            setPurchases(pData);
            setProducts(prodData);
            setLocations(locData);

            if (tSnap && tSnap.exists()) {
                const tData = { id: tSnap.id, ...tSnap.data() } as Ticket;
                setTicketDoc(tData);
                const initialRev = tData.revenue || tData.surveyBudget?.subtotal || tData.surveyBudget?.totalEstimated || 0;
                if (initialRev > 0) setRevenueInput(String(initialRev));
            }

            // Auto Select assigned vehicle logic could be reused here
            const currentUid = userId || auth.currentUser?.uid;

            if (currentUid) {
                const assigned = locData.find(l => l.responsibleUserId === currentUid);
                if (assigned) setFormData(prev => ({ ...prev, targetLocationId: assigned.id }));
                else if (locData.length > 0) setFormData(prev => ({ ...prev, targetLocationId: locData[0].id }));
            }

        } catch (error) {
            console.error(error);
        } finally {
            setLoading(false);
        }
    };

    const handleSaveTicketRevenue = async () => {
        const revNum = Number(revenueInput) || 0;
        setSavingRevenue(true);
        try {
            const matCost = purchases.reduce((acc, p) => {
                const sum = (p.items || []).filter(i => i.isInventory).reduce((s, i) => s + (i.total || 0), 0);
                return acc + sum;
            }, 0);
            const netPurchases = purchases.reduce((acc, p) => acc + (p.subtotal || (p.total - (p.tax || 0))), 0);
            const otherCost = Math.max(0, netPurchases - matCost);
            const labor = (ticketDoc?.laborHours || 0) * (ticketDoc?.laborRate || 850) || ticketDoc?.surveyBudget?.laborCost || 0;
            const totalCost = Math.round((netPurchases + labor + (ticketDoc?.vehicleMileageCost || 0)) * 100) / 100;
            const profitMargin = revNum > 0 ? Math.round(((revNum - totalCost) / revNum) * 1000) / 10 : 0;

            await updateDoc(doc(db, "tickets", ticketId), {
                revenue: revNum,
                materialsCost: Math.round(matCost * 100) / 100,
                otherCosts: Math.round(otherCost * 100) / 100,
                totalCost,
                profitMargin
            });
            setTicketDoc(prev => prev ? { ...prev, revenue: revNum, materialsCost: matCost, otherCosts: otherCost, totalCost, profitMargin } : prev);
            setEditingRevenue(false);
        } catch (err) {
            console.error("Error actualizando ingreso del ticket:", err);
        } finally {
            setSavingRevenue(false);
        }
    };

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files?.[0]) {
            const f = e.target.files[0];
            setFile(f);
            setPreviewUrl(URL.createObjectURL(f));
            setDuplicateAlert(null);
        }
    };

    const handleAnalyze = async () => {
        if (!file) return;
        setAnalyzing(true);
        setDuplicateAlert(null);
        try {
            // Compress the image before sending to Server Action to prevent Vercel 413 Payload Too Large / timeout
            const { compressImage } = await import("@/lib/image-utils");
            let compressedFile: Blob;
            try {
                compressedFile = await compressImage(file, 1600, 0.85);
            } catch (err) {
                console.warn("Failed to compress, using original", err);
                compressedFile = file;
            }

            const { analyzeReceiptAction } = await import("@/app/actions/analyze-receipt");

            const reqData = new FormData();
            reqData.append("file", compressedFile, file.name);
            const { auth: firebaseAuth } = await import("@/lib/firebase");
            reqData.append("idToken", (await firebaseAuth.currentUser?.getIdToken()) || "");

            // Mejora 2: Ejecutar en paralelo el análisis IA de Gemini y la lectura criptográfica del QR DGII en la imagen
            const [result, qrDecoded] = await Promise.all([
                analyzeReceiptAction(reqData),
                tryDecodeDgiiQrFromImageFile(file)
            ]);

            if (!result.success || !result.data) {
                throw new Error(result.error || "Failed to analyze receipt");
            }

            const data = mergeAiWithDgiiQr(result.data, qrDecoded);

            // Mejora 1: Verificar si este comprobante ya fue registrado previamente en Firestore
            if (isOnline) {
                const dupCheck = await checkDuplicatePurchase({
                    eNcf: data.eNcf || data.eNCF,
                    ncf: data.ncf,
                    rnc: data.rnc || data.rncEmisor,
                    date: data.date,
                    total: data.total
                });
                if (dupCheck.isDuplicate && dupCheck.message) {
                    setDuplicateAlert(dupCheck.message);
                }
            }

            // Auto-Classify & Match Products
            const processedItems = (data.items || []).map((item: any) => {
                const desc = (item.description || "").toLowerCase();
                let isInv = typeof item.isInventory === "boolean" ? item.isInventory : false;

                if (KW_INVENTORY.some(k => desc.includes(k))) isInv = true;
                if (KW_EXPENSE.some(k => desc.includes(k))) isInv = false;

                let matchedId = undefined;
                if (isInv) {
                    const match = products.find(p => p.name.toLowerCase().includes(desc) || desc.includes(p.name.toLowerCase()));
                    if (match) matchedId = match.id;
                }

                return {
                    description: item.description || "Item Nuevo",
                    quantity: item.quantity || 1,
                    unitPrice: item.unitPrice || 0,
                    tax: item.tax || 0,
                    total: item.total || ((item.quantity || 1) * (item.unitPrice || 0)),
                    isInventory: isInv,
                    classification: item.classification,
                    matchedProductId: matchedId
                } as PurchaseItem;
            });

            if (processedItems.length === 0) {
                processedItems.push({
                    description: "Detalle de compra",
                    quantity: 1,
                    unitPrice: 0,
                    total: 0,
                    isInventory: false
                });
            }

            setFormData(prev => ({
                ...prev,
                providerName: data.providerName || data.provider || "",
                rnc: data.rnc || data.rncEmisor || "",
                ncf: data.ncf || "",
                eNcf: data.eNcf || data.eNCF || "",
                securityCode: data.securityCode || "",
                documentKind: data.documentKind || "ECF_CREDITO_FISCAL",
                expenseType: data.expenseType || "OPEX_TICKET",
                costCategory: data.costCategory || "MATERIALES_DIRECTOS",
                costSubcategory: data.costSubcategory || "Materiales e Insumos HVAC",
                dgiiTaxType: data.dgiiTaxType || "09",
                buyerRnc: data.buyerRnc || "131947532",
                buyerName: data.buyerName || "HECHO SRL",
                status: data.status || "ACEPTADA",
                date: data.date || new Date().toISOString().split('T')[0],
                currency: data.currency || "DOP",
                paymentMethod: data.paymentMethod || prev.paymentMethod || "CARD",
                tax: data.tax || 0,
                propinaLegal: data.propinaLegal || 0,
                isc: data.isc || 0,
                otherTaxes: data.otherTaxes || 0,
                discount: data.discount || 0,
                total: data.total || 0,
                items: processedItems,
                vehiclePlate: data.fuelDetails?.vehiclePlate || "",
                fuelGallons: data.fuelDetails?.fuelGallons || 0,
                odometerKm: data.fuelDetails?.odometerKm || 0,
                assetCategory: data.assetDetails?.assetCategory || "HVAC_EQUIPMENT",
                assetModel: [data.assetDetails?.brand, data.assetDetails?.assetModel].filter(Boolean).join(" ") || "",
                serialNumber: data.assetDetails?.serialNumber || "",
                estimatedUsefulMonths: data.assetDetails?.estimatedUsefulMonths || 60,
                syncCapexToCostStructure: true,
                qrVerified: data.qrVerified || false,
                confidence: data.confidence || "HIGH",
                warnings: data.warnings || [],
                summaryNotes: data.summaryNotes || "",
                manualTotal: 0,
                useManualTotal: false
            }));

            setStep(2);
        } catch (error) {
            console.error(error);
            alert("Error analizando imagen (AI): " + (error as Error).message);
        } finally {
            setAnalyzing(false);
        }
    };

    const updateItem = (index: number, updates: Partial<PurchaseItem>) => {
        const newItems = [...formData.items];
        newItems[index] = { ...newItems[index], ...updates };

        if (updates.quantity !== undefined || updates.unitPrice !== undefined) {
            newItems[index].total = Math.round(newItems[index].quantity * newItems[index].unitPrice * 100) / 100;
        }

        setFormData({ ...formData, items: newItems });
    };

    const toggleItemType = (index: number) => {
        const item = formData.items[index];
        updateItem(index, { isInventory: !item.isInventory });
    };

    const handleSave = async () => {
        setSaving(true);
        try {
            // Recalculate items to make sure item.total = item.quantity * item.unitPrice
            const recalcItems = formData.items.map(item => ({
                ...item,
                total: Math.round(item.quantity * item.unitPrice * 100) / 100
            }));

            // If items list is empty, create a single summary item using the manual total
            const finalItems = recalcItems.length > 0 ? recalcItems : [
                {
                    description: "Compra registrada manualmente",
                    quantity: 1,
                    unitPrice: formData.manualTotal > 0 ? formData.manualTotal : 0,
                    total: formData.manualTotal > 0 ? formData.manualTotal : 0,
                    isInventory: false
                }
            ];

            const effectiveSubtotal = Math.round(finalItems.reduce((acc, i) => acc + i.total, 0) * 100) / 100;
            const totalTax = Math.round((formData.tax || 0) * 100) / 100;
            const total = Math.round((effectiveSubtotal + totalTax) * 100) / 100;

            // Mejora 1: Validación anti-duplicado antes de guardar
            if (isOnline) {
                const dupCheck = await checkDuplicatePurchase({
                    eNcf: formData.eNcf,
                    ncf: formData.ncf,
                    rnc: formData.rnc,
                    date: formData.date,
                    total
                });
                if (dupCheck.isDuplicate && dupCheck.message) {
                    const proceed = window.confirm(`${dupCheck.message}\n\n¿Deseas guardar este comprobante de todas formas?`);
                    if (!proceed) {
                        setSaving(false);
                        return;
                    }
                }
            }

            // Upload image to Firebase Storage
            let receiptUrl = "";
            if (file) {
                try {
                    const ext = file.name.split('.').pop() || 'jpg';
                    const storageRef = ref(storage, `receipts/${ticketId}/${Date.now()}.${ext}`);
                    await uploadBytes(storageRef, file);
                    receiptUrl = await getDownloadURL(storageRef);
                } catch (uploadErr) {
                    console.warn("Storage upload failed, continuing without image URL:", uploadErr);
                }
            }

            const parsedDate = formData.date ? new Date(formData.date + "T12:00:00") : new Date();
            const currentUid = userId || auth.currentUser?.uid || "unknown";

            // Mejora 3: Si es CAPEX_EQUIPO y está activo syncCapexToCostStructure, registrar cuota mensual en Estructura de Costos
            let amortizationCostId: string | null = null;
            if (isOnline && formData.expenseType === "CAPEX_EQUIPO" && formData.syncCapexToCostStructure && total > 0) {
                amortizationCostId = await registerCapexAmortizationInCostStructure({
                    providerName: formData.providerName || "Proveedor CAPEX",
                    assetModel: formData.assetModel || finalItems[0]?.description || "Equipo / Herramienta",
                    serialNumber: formData.serialNumber || undefined,
                    totalAmount: effectiveSubtotal > 0 ? effectiveSubtotal : total,
                    estimatedUsefulMonths: formData.estimatedUsefulMonths || 60,
                    ncf: formData.eNcf || formData.ncf || undefined,
                    userId: currentUid,
                    userName: auth.currentUser?.displayName || auth.currentUser?.email || "Técnico / Admin"
                });
            }

            const purchaseParams: any = {
                ticketId,
                ticketNumber: ticketNumber || undefined,
                expenseType: formData.expenseType,
                costCategory: formData.costCategory,
                costSubcategory: formData.costSubcategory,
                documentKind: formData.documentKind,
                providerName: formData.providerName || "Proveedor General",
                rnc: formData.rnc || undefined,
                ncf: formData.ncf || undefined,
                eNcf: formData.eNcf || undefined,
                buyerRnc: formData.buyerRnc || undefined,
                buyerName: formData.buyerName || undefined,
                status: formData.status || undefined,
                date: parsedDate as any,
                currency: formData.currency,
                subtotal: effectiveSubtotal,
                discount: formData.discount || 0,
                tax: totalTax,
                propinaLegal: formData.propinaLegal || 0,
                isc: formData.isc || 0,
                otherTaxes: formData.otherTaxes || 0,
                total: total,
                items: finalItems,
                paymentMethod: formData.paymentMethod,
                notes: formData.summaryNotes || undefined,
                evidenceUrls: receiptUrl ? [receiptUrl] : [],
                qrVerified: formData.qrVerified || false,
                amortizationCostId: amortizationCostId || undefined,
                dgiiData: {
                    rncEmisor: formData.rnc || undefined,
                    rncComprador: formData.buyerRnc || undefined,
                    eNcf: formData.eNcf || undefined,
                    ncf: formData.ncf || undefined,
                    documentKind: formData.documentKind,
                    securityCode: formData.securityCode || undefined,
                    taxType: formData.dgiiTaxType,
                    propinaLegal: formData.propinaLegal || 0,
                    isc: formData.isc || 0,
                    otherTaxes: formData.otherTaxes || 0,
                    discount: formData.discount || 0,
                    paymentMethodCode: formData.paymentMethod === "CASH" ? "01" : formData.paymentMethod === "TRANSFER" ? "02" : "03",
                },
                vehicleDetails: formData.expenseType === "COMBUSTIBLE" ? {
                    vehiclePlate: formData.vehiclePlate || undefined,
                    fuelGallons: formData.fuelGallons || undefined,
                    odometerKm: formData.odometerKm || undefined,
                } : undefined,
                assetDetails: formData.expenseType === "CAPEX_EQUIPO" ? {
                    assetCategory: formData.assetCategory,
                    assetModel: formData.assetModel || undefined,
                    serialNumber: formData.serialNumber || undefined,
                    estimatedUsefulMonths: formData.estimatedUsefulMonths || 60,
                    monthlyDepreciation: Math.round((total / (formData.estimatedUsefulMonths || 60)) * 100) / 100
                } : undefined,
                userId: currentUid,
                addToInventory: formData.addToInventory,
                inventoryTargetLocationId: formData.targetLocationId
            };

            if (isOnline) {
                await registerPurchase(purchaseParams);
                // Mejora 4: Sincronizar costos acumulados en el documento del Ticket para rentabilidad en tiempo real
                try {
                    const updatedPurchases = await getPurchasesByTicket(ticketId);
                    const matCost = updatedPurchases.reduce((acc, p) => {
                        const s = (p.items || []).filter(i => i.isInventory).reduce((sum, i) => sum + (i.total || 0), 0);
                        return acc + s;
                    }, 0);
                    const netTotal = updatedPurchases.reduce((acc, p) => acc + (p.subtotal || (p.total - (p.tax || 0))), 0);
                    const othCost = Math.max(0, netTotal - matCost);
                    const rev = ticketDoc?.revenue || ticketDoc?.surveyBudget?.subtotal || ticketDoc?.surveyBudget?.totalEstimated || 0;
                    const labor = (ticketDoc?.laborHours || 0) * (ticketDoc?.laborRate || 850) || ticketDoc?.surveyBudget?.laborCost || 0;
                    const totCost = Math.round((netTotal + labor + (ticketDoc?.vehicleMileageCost || 0)) * 100) / 100;
                    const margin = rev > 0 ? Math.round(((rev - totCost) / rev) * 1000) / 10 : undefined;

                    await updateDoc(doc(db, "tickets", ticketId), {
                        materialsCost: Math.round(matCost * 100) / 100,
                        otherCosts: Math.round(othCost * 100) / 100,
                        totalCost: totCost,
                        ...(margin !== undefined ? { profitMargin: margin } : {})
                    });
                } catch (syncErr) {
                    console.warn("No se pudo actualizar el resumen de costos del ticket:", syncErr);
                }
            } else {
                // Offline Logic
                const tempId = `temp_${Date.now()}`;
                const offlinePurchase: Purchase = {
                    ...purchaseParams,
                    id: tempId,
                    date: Timestamp.fromDate(parsedDate),
                    createdAt: Timestamp.now(),
                    createdByUserId: currentUid,
                } as unknown as Purchase;

                await queuePurchaseCreation(purchaseParams, offlinePurchase);

                // Optimistic UI Update
                setPurchases(prev => [offlinePurchase, ...prev]);
            }

            setIsDialogOpen(false);
            setFile(null);
            setPreviewUrl(null);
            setDuplicateAlert(null);
            setStep(1);
            setFormData({
                providerName: "",
                rnc: "",
                ncf: "",
                eNcf: "",
                securityCode: "",
                documentKind: "ECF_CREDITO_FISCAL",
                expenseType: "OPEX_TICKET",
                costCategory: "MATERIALES_DIRECTOS",
                costSubcategory: "Materiales e Insumos HVAC",
                dgiiTaxType: "09",
                buyerRnc: "131947532",
                buyerName: "HECHO SRL",
                status: "ACEPTADA",
                date: new Date().toISOString().split('T')[0],
                currency: "DOP",
                tax: 0,
                propinaLegal: 0,
                isc: 0,
                otherTaxes: 0,
                discount: 0,
                total: 0,
                manualTotal: 0,
                useManualTotal: false,
                items: [],
                paymentMethod: "CASH",
                addToInventory: false,
                targetLocationId: formData.targetLocationId,
                vehiclePlate: "",
                fuelGallons: 0,
                odometerKm: 0,
                assetCategory: "HVAC_EQUIPMENT",
                assetModel: "",
                serialNumber: "",
                estimatedUsefulMonths: 60,
                syncCapexToCostStructure: true,
                qrVerified: false,
                confidence: "HIGH",
                warnings: [],
                summaryNotes: ""
            });
            if (isOnline) loadData(); // Reload if online, otherwise we did optimistic update
        } catch (error: any) {
            console.error(error);
            alert(`Error guardando compra: ${error.message || "Verifica los datos."}`);
        } finally {
            setSaving(false);
        }
    };

    // Calculate Global Totals & Real-Time Ticket Profitability (Mejora 4)
    const totalPurchasesCost = purchases.reduce((acc, p) => acc + (p.total || 0), 0);
    const totalPurchasesNet = purchases.reduce((acc, p) => acc + (p.subtotal || Math.max(0, (p.total || 0) - (p.tax || 0))), 0);
    const totalItbisCredit = purchases.reduce((acc, p) => acc + (p.tax || 0), 0);
    const materialsPurchasedCost = purchases.reduce((acc, p) => {
        const matSum = (p.items || []).filter(i => i.isInventory).reduce((sum, i) => sum + (i.total || 0), 0);
        return acc + matSum;
    }, 0);
    const expensesPurchasedCost = totalPurchasesCost - materialsPurchasedCost;

    const ticketRevenue = ticketDoc?.revenue || ticketDoc?.surveyBudget?.subtotal || ticketDoc?.surveyBudget?.totalEstimated || 0;
    const ticketLaborCost = ((ticketDoc?.laborHours || 0) * (ticketDoc?.laborRate || 850)) || ticketDoc?.surveyBudget?.laborCost || 0;
    const ticketMileageCost = ticketDoc?.vehicleMileageCost || 0;
    const totalTicketExecutedCost = totalPurchasesNet + ticketLaborCost + ticketMileageCost;
    const grossProfit = ticketRevenue - totalTicketExecutedCost;
    const grossMarginPct = ticketRevenue > 0 ? (grossProfit / ticketRevenue) * 100 : 0;
    const costRatioPct = ticketRevenue > 0 ? Math.min(100, Math.round((totalTicketExecutedCost / ticketRevenue) * 100)) : 0;

    // Calculate Summaries for active form
    const invTotal = formData.items.filter(i => i.isInventory).reduce((acc, i) => acc + i.total, 0);
    const expTotal = formData.items.filter(i => !i.isInventory).reduce((acc, i) => acc + i.total, 0);

    return (
        <div className="space-y-6">
            {/* 1. Resumen Financiero Ejecutivo del Ticket */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Card className="border-slate-200/80 shadow-sm rounded-2xl bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-emerald-950/20 dark:to-teal-950/20 border">
                    <CardContent className="p-4 flex items-center justify-between">
                        <div>
                            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">Total Compras</p>
                            <h3 className="text-xl font-extrabold text-emerald-950 dark:text-emerald-100 font-mono mt-0.5">
                                RD$ {totalPurchasesCost.toLocaleString("es-DO", { minimumFractionDigits: 2 })}
                            </h3>
                            <p className="text-[10px] text-emerald-600 mt-0.5">
                                {purchases.length} {purchases.length === 1 ? 'factura' : 'facturas'} • ITBIS: RD$ {totalItbisCredit.toLocaleString("es-DO", { minimumFractionDigits: 2 })}
                            </p>
                        </div>
                        <div className="p-3 bg-emerald-100 dark:bg-emerald-900/40 rounded-2xl text-emerald-700">
                            <DollarSign className="w-5 h-5" />
                        </div>
                    </CardContent>
                </Card>

                <Card className="border-slate-200/80 shadow-sm rounded-2xl bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/20 dark:to-indigo-950/20 border">
                    <CardContent className="p-4 flex items-center justify-between">
                        <div>
                            <p className="text-[11px] font-bold uppercase tracking-wider text-blue-800 dark:text-blue-300">Materiales Callejeros</p>
                            <h3 className="text-xl font-extrabold text-blue-950 dark:text-blue-100 font-mono mt-0.5">
                                RD$ {materialsPurchasedCost.toLocaleString("es-DO", { minimumFractionDigits: 2 })}
                            </h3>
                            <p className="text-[10px] text-blue-600 mt-0.5">Insumos para el trabajo</p>
                        </div>
                        <div className="p-3 bg-blue-100 dark:bg-blue-900/40 rounded-2xl text-blue-700">
                            <Package className="w-5 h-5" />
                        </div>
                    </CardContent>
                </Card>

                <Card className="border-slate-200/80 shadow-sm rounded-2xl bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-950/20 dark:to-orange-950/20 border">
                    <CardContent className="p-4 flex items-center justify-between">
                        <div>
                            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">Viáticos y Gastos</p>
                            <h3 className="text-xl font-extrabold text-amber-950 dark:text-amber-100 font-mono mt-0.5">
                                RD$ {expensesPurchasedCost.toLocaleString("es-DO", { minimumFractionDigits: 2 })}
                            </h3>
                            <p className="text-[10px] text-amber-600 mt-0.5">Comida, combustible, etc.</p>
                        </div>
                        <div className="p-3 bg-amber-100 dark:bg-amber-900/40 rounded-2xl text-amber-700">
                            <Coffee className="w-5 h-5" />
                        </div>
                    </CardContent>
                </Card>
            </div>

            {/* 1.5 Mejora 4: Barra de Rentabilidad en Tiempo Real del Ticket */}
            <Card className={`rounded-2xl border shadow-sm ${
                ticketRevenue > 0 && grossMarginPct < 35
                    ? "border-rose-200 bg-rose-50/40"
                    : "border-slate-200 bg-slate-50/60"
            }`}>
                <CardContent className="p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <TrendingUp className={`w-4 h-4 ${ticketRevenue > 0 && grossMarginPct < 35 ? "text-rose-600" : "text-indigo-600"}`} />
                            <span className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                                Control de Rentabilidad del Ticket (Cotizado vs. Ejecutado)
                            </span>
                        </div>
                        {!editingRevenue ? (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 text-[11px] font-semibold border-slate-300 bg-white"
                                onClick={() => {
                                    setRevenueInput(String(ticketRevenue || ""));
                                    setEditingRevenue(true);
                                }}
                            >
                                {ticketRevenue > 0 ? "Editar Monto Cotizado/Facturado" : "+ Definir Monto Cotizado (RD$)"}
                            </Button>
                        ) : (
                            <div className="flex items-center gap-1.5">
                                <Input
                                    type="number"
                                    placeholder="Monto sin ITBIS (RD$)"
                                    className="h-7 w-36 text-xs font-mono bg-white"
                                    value={revenueInput}
                                    onChange={(e) => setRevenueInput(e.target.value)}
                                />
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={savingRevenue}
                                    onClick={handleSaveTicketRevenue}
                                    className="h-7 text-[11px] bg-indigo-600 hover:bg-indigo-700 text-white px-2.5"
                                >
                                    {savingRevenue ? <Loader2 className="w-3 h-3 animate-spin" /> : "Guardar"}
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setEditingRevenue(false)}
                                    className="h-7 text-[11px] px-2"
                                >
                                    Cancelar
                                </Button>
                            </div>
                        )}
                    </div>

                    {ticketRevenue > 0 ? (
                        <div className="space-y-2">
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                                <div className="bg-white p-2.5 rounded-xl border border-slate-200/80">
                                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Ingreso Neto</span>
                                    <span className="font-mono font-bold text-slate-900">
                                        RD$ {ticketRevenue.toLocaleString("es-DO", { minimumFractionDigits: 2 })}
                                    </span>
                                </div>
                                <div className="bg-white p-2.5 rounded-xl border border-slate-200/80">
                                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Compras (Sin ITBIS)</span>
                                    <span className="font-mono font-bold text-blue-700">
                                        RD$ {totalPurchasesNet.toLocaleString("es-DO", { minimumFractionDigits: 2 })}
                                    </span>
                                </div>
                                <div className="bg-white p-2.5 rounded-xl border border-slate-200/80">
                                    <span className="text-[10px] text-slate-500 block uppercase font-bold">M. Obra + Flotilla</span>
                                    <span className="font-mono font-bold text-slate-700">
                                        RD$ {(ticketLaborCost + ticketMileageCost).toLocaleString("es-DO", { minimumFractionDigits: 2 })}
                                    </span>
                                </div>
                                <div className={`p-2.5 rounded-xl border ${
                                    grossProfit < 0
                                        ? "bg-rose-100/80 border-rose-300 text-rose-950"
                                        : grossMarginPct < 35
                                        ? "bg-amber-100/80 border-amber-300 text-amber-950"
                                        : "bg-emerald-100/80 border-emerald-300 text-emerald-950"
                                }`}>
                                    <span className="text-[10px] block uppercase font-bold opacity-80">
                                        Margen Bruto ({grossMarginPct.toFixed(1)}%)
                                    </span>
                                    <span className="font-mono font-extrabold">
                                        RD$ {grossProfit.toLocaleString("es-DO", { minimumFractionDigits: 2 })}
                                    </span>
                                </div>
                            </div>

                            <div className="w-full bg-slate-200 h-2.5 rounded-full overflow-hidden">
                                <div
                                    className={`h-full transition-all ${
                                        grossProfit < 0
                                            ? "bg-rose-600"
                                            : grossMarginPct < 35
                                            ? "bg-amber-500"
                                            : "bg-emerald-500"
                                    }`}
                                    style={{ width: `${costRatioPct}%` }}
                                />
                            </div>
                            <div className="flex justify-between text-[11px] text-slate-600 font-medium">
                                <span>Costo Absorbido: {costRatioPct}% del ingreso</span>
                                {grossMarginPct < 35 && (
                                    <span className="text-rose-700 font-bold">
                                        ⚠️ Alerta: El margen bruto está por debajo del objetivo (35%).
                                    </span>
                                )}
                            </div>
                        </div>
                    ) : (
                        <p className="text-xs text-slate-500">
                            Costo neto acumulado en facturas: <strong className="font-mono text-slate-800">RD$ {totalPurchasesNet.toLocaleString("es-DO", { minimumFractionDigits: 2 })}</strong> (+ RD$ {totalItbisCredit.toLocaleString("es-DO", { minimumFractionDigits: 2 })} de ITBIS adelantable en 606). Define el monto cotizado/facturado arriba para monitorear el margen en vivo.
                        </p>
                    )}
                </CardContent>
            </Card>

            {/* 2. Botón de Registro de Compras */}
            <div className="flex flex-col sm:flex-row gap-3">
                <Button
                    onClick={() => {
                        setStep(1);
                        setDuplicateAlert(null);
                        setIsDialogOpen(true);
                    }}
                    className="flex-1 h-12 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-2xl shadow-sm gap-2 text-sm"
                >
                    <Camera className="w-4 h-4" />
                    📸 Registrar Compra con Foto / IA + QR
                </Button>

                <Button
                    variant="outline"
                    onClick={() => {
                        setStep(2);
                        setDuplicateAlert(null);
                        setFormData(prev => ({
                            ...prev,
                            providerName: "",
                            manualTotal: 0,
                            qrVerified: false,
                            items: [{ description: "Compra de materiales", quantity: 1, unitPrice: 0, total: 0, isInventory: true }]
                        }));
                        setIsDialogOpen(true);
                    }}
                    className="h-12 border-slate-300 text-slate-700 hover:bg-slate-50 font-semibold rounded-2xl gap-2 text-sm px-6"
                >
                    <Plus className="w-4 h-4 text-blue-600" />
                    ⚡ Registro Manual Rápido
                </Button>
            </div>

            {/* Action Dialog */}
            <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
                <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-6 rounded-3xl">
                    <DialogHeader>
                        <DialogTitle className="text-xl font-extrabold text-slate-900 flex items-center gap-2">
                            <Receipt className="w-5 h-5 text-blue-600" />
                            Registrar Compra / Factura de Calle
                        </DialogTitle>
                    </DialogHeader>

                    {step === 1 && (
                        <div className="flex flex-col items-center gap-4 py-6">
                            {/* Total Manual — campo rápido prominente */}
                            <div className="w-full bg-amber-50 border-2 border-amber-300 rounded-xl p-4">
                                <label className="text-xs font-bold text-amber-700 uppercase tracking-wide block mb-1">Total de la Factura (RD$)</label>
                                <div className="flex items-center gap-2">
                                    <span className="text-2xl font-bold text-amber-600">$</span>
                                    <input
                                        type="number"
                                        inputMode="decimal"
                                        placeholder="0.00"
                                        value={formData.manualTotal || ""}
                                        onChange={e => setFormData(prev => ({ ...prev, manualTotal: Number(e.target.value), useManualTotal: Number(e.target.value) > 0 }))}
                                        className="flex-1 text-3xl font-bold bg-transparent border-none outline-none text-amber-900 placeholder-amber-300"
                                    />
                                </div>
                                {formData.manualTotal > 0 && (
                                    <p className="text-xs text-amber-600 mt-1">✓ Total confirmado: RD$ {formData.manualTotal.toLocaleString()}</p>
                                )}
                            </div>

                            {/* Foto del bauche */}
                            <div className="w-full h-44 bg-gray-100 rounded-lg flex items-center justify-center border-2 border-dashed relative overflow-hidden">
                                {previewUrl ? (
                                    <img src={previewUrl} className="object-contain h-full w-full" />
                                ) : (
                                    <div className="flex flex-col items-center gap-2 text-gray-400">
                                        <Camera className="h-10 w-10" />
                                        <span className="text-xs">Toca para tomar foto del bauche (extrae IA + QR DGII)</span>
                                    </div>
                                )}
                                <input
                                    type="file"
                                    accept="image/*"
                                    capture="environment"
                                    className="absolute inset-0 opacity-0 cursor-pointer"
                                    onChange={handleFileSelect}
                                />
                            </div>

                            <div className="flex gap-2 w-full">
                                <Button
                                    onClick={handleAnalyze}
                                    disabled={!file || analyzing}
                                    size="lg"
                                    variant="outline"
                                    className="flex-1"
                                >
                                    {analyzing ? <Loader2 className="animate-spin mr-2" /> : <Sparkles className="mr-2 h-4 w-4 text-indigo-600" />}
                                    Analizar con IA + QR
                                </Button>
                                <Button
                                    onClick={() => {
                                        // Skip AI and go directly to review with manual total
                                        if (formData.manualTotal <= 0) {
                                            alert("Ingresa el total de la factura primero.");
                                            return;
                                        }
                                        if (formData.items.length === 0) {
                                            setFormData(prev => ({ ...prev, items: [{ description: "Compra en calle", quantity: 1, unitPrice: prev.manualTotal, total: prev.manualTotal, isInventory: false }] }));
                                        }
                                        setStep(2);
                                    }}
                                    size="lg"
                                    className="flex-1 bg-green-600 hover:bg-green-700"
                                    disabled={formData.manualTotal <= 0}
                                >
                                    <CheckCircle2 className="mr-2" />
                                    Confirmar Total
                                </Button>
                            </div>
                        </div>
                    )}

                    {step === 2 && (
                        <div className="space-y-6">
                            {/* Mejora 1: Alerta Roja de Comprobante Duplicado */}
                            {duplicateAlert && (
                                <div className="bg-rose-50 border-2 border-rose-400 rounded-2xl p-3.5 flex items-start gap-2.5 text-rose-950 shadow-sm">
                                    <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                                    <div className="text-xs space-y-1">
                                        <p className="font-black uppercase tracking-wide text-rose-800">¡Alerta de Comprobante Duplicado!</p>
                                        <p className="font-medium">{duplicateAlert}</p>
                                    </div>
                                </div>
                            )}

                            {/* Alertas de Auditoría Fiscal IA */}
                            {formData.warnings && formData.warnings.length > 0 && (
                                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-1.5">
                                    <div className="flex items-center gap-1.5 text-amber-800 text-xs font-extrabold uppercase tracking-wide">
                                        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                                        Observaciones Fiscales Detectadas
                                    </div>
                                    <ul className="list-disc pl-5 space-y-0.5 text-xs text-amber-900">
                                        {formData.warnings.map((w, idx) => (
                                            <li key={idx}>{w}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}

                            {/* Clasificación Inteligente: Tipo de Factura, Gasto y Costo */}
                            <div className="bg-indigo-50/70 p-4 rounded-2xl border border-indigo-100 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="text-xs font-black uppercase tracking-wider text-indigo-900">
                                        Clasificación Fiscal, Gasto & Centro de Costo
                                    </h4>
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        {formData.qrVerified && (
                                            <Badge className="bg-emerald-600 text-white text-[10px] flex items-center gap-1">
                                                <QrCode className="w-3 h-3" /> QR DGII Verificado
                                            </Badge>
                                        )}
                                        <Badge className="bg-indigo-600 text-white text-[10px]">
                                            {FISCAL_DOCUMENT_LABELS[formData.documentKind] || formData.documentKind}
                                        </Badge>
                                        <Badge variant="outline" className="text-[10px] border-indigo-300 text-indigo-800 bg-white">
                                            Confianza IA: {formData.confidence === "HIGH" ? "Alta" : formData.confidence === "MEDIUM" ? "Media" : "Revisión Manual"}
                                        </Badge>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <div className="space-y-1">
                                        <Label className="text-xs text-indigo-900 font-semibold">Tipo de Comprobante / Documento</Label>
                                        <select
                                            className="w-full h-9 rounded-lg border border-indigo-200 bg-white px-2.5 text-xs font-medium text-slate-800"
                                            value={formData.documentKind}
                                            onChange={e => setFormData({ ...formData, documentKind: e.target.value as FiscalDocumentKind })}
                                        >
                                            {Object.entries(FISCAL_DOCUMENT_LABELS).map(([k, label]) => (
                                                <option key={k} value={k}>{label}</option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="space-y-1">
                                        <Label className="text-xs text-indigo-900 font-semibold">Tipo Contable (Gasto / Costo / CAPEX)</Label>
                                        <select
                                            className="w-full h-9 rounded-lg border border-indigo-200 bg-white px-2.5 text-xs font-medium text-slate-800"
                                            value={formData.expenseType}
                                            onChange={e => setFormData({ ...formData, expenseType: e.target.value as ExpenseType })}
                                        >
                                            <option value="OPEX_TICKET">Costo Directo de Ticket (Materiales / Viáticos)</option>
                                            <option value="COMBUSTIBLE">Combustible & Peajes de Flotilla</option>
                                            <option value="CAPEX_EQUIPO">CAPEX (Equipos HVAC / Herramientas / Activos)</option>
                                            <option value="OPEX_GENERAL">Gasto Operativo Fijo (Almacén / Servicios)</option>
                                        </select>
                                    </div>

                                    <div className="space-y-1">
                                        <Label className="text-xs text-indigo-900 font-semibold">Categoría de Costo</Label>
                                        <select
                                            className="w-full h-9 rounded-lg border border-indigo-200 bg-white px-2.5 text-xs font-medium text-slate-800"
                                            value={formData.costCategory}
                                            onChange={e => setFormData({ ...formData, costCategory: e.target.value as CostCategoryCode })}
                                        >
                                            <option value="MATERIALES_DIRECTOS">Materiales Directos e Insumos HVAC</option>
                                            <option value="FLOTILLA">Flotilla (Combustible, Peajes, Vehículos)</option>
                                            <option value="VIATICOS_CAMPO">Viáticos de Campo (Alimentación, Hidratación, Parqueo)</option>
                                            <option value="CAPEX_ACTIVOS">Activos Fijos y Herramientas (CAPEX)</option>
                                            <option value="GASTOS_FIJOS">Gastos Fijos y Servicios (Local, Luz, Telecom)</option>
                                            <option value="NOMINA">Mano de Obra / Subcontratos</option>
                                            <option value="OTROS">Otros Gastos</option>
                                        </select>
                                    </div>

                                    <div className="space-y-1">
                                        <Label className="text-xs text-indigo-900 font-semibold">Código Bienes y Servicios (Formato 606 DGII)</Label>
                                        <select
                                            className="w-full h-9 rounded-lg border border-indigo-200 bg-white px-2.5 text-xs font-medium text-slate-800"
                                            value={formData.dgiiTaxType}
                                            onChange={e => setFormData({ ...formData, dgiiTaxType: e.target.value as Dgii606TaxType })}
                                        >
                                            {Object.entries(DGII_606_CATEGORIES).map(([code, label]) => (
                                                <option key={code} value={code}>{label}</option>
                                            ))}
                                        </select>
                                    </div>
                                </div>
                            </div>

                            {/* Grid de Datos Generales */}
                            <div className="space-y-4">
                                {/* Sección Emisor */}
                                <div className="bg-slate-50/50 p-4 rounded-xl border border-slate-100 space-y-3">
                                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Datos del Emisor</h4>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                        <div className="space-y-1.5">
                                            <Label className="text-xs text-slate-600">Proveedor (Razón Social Emisor)</Label>
                                            <Input
                                                value={formData.providerName}
                                                onChange={e => setFormData({ ...formData, providerName: e.target.value })}
                                                placeholder="Ej. Ferretería Popular"
                                                className="bg-white"
                                            />
                                        </div>
                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between">
                                                <Label className="text-xs text-slate-600">RNC Emisor</Label>
                                                {formData.rnc && (
                                                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${validateRNCorCedula(formData.rnc) ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                                                        {validateRNCorCedula(formData.rnc) ? 'Válido' : 'Inválido'}
                                                    </span>
                                                )}
                                            </div>
                                            <Input
                                                value={formData.rnc}
                                                onChange={e => setFormData({ ...formData, rnc: e.target.value })}
                                                placeholder="101000000"
                                                className={`bg-white font-mono ${formData.rnc && !validateRNCorCedula(formData.rnc) ? 'border-red-300 focus-visible:ring-red-500' : ''}`}
                                            />
                                        </div>
                                    </div>
                                </div>

                                {/* Sección Comprador */}
                                <div className="bg-slate-50/50 p-4 rounded-xl border border-slate-100 space-y-3">
                                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Datos del Comprador</h4>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                        <div className="space-y-1.5">
                                            <Label className="text-xs text-slate-600">Comprador (Razón Social)</Label>
                                            <Input
                                                value={formData.buyerName}
                                                onChange={e => setFormData({ ...formData, buyerName: e.target.value })}
                                                placeholder="HECHO SRL"
                                                className="bg-white"
                                            />
                                        </div>
                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between">
                                                <Label className="text-xs text-slate-600">RNC Comprador</Label>
                                                {formData.buyerRnc && (
                                                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${validateRNCorCedula(formData.buyerRnc) ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                                                        {validateRNCorCedula(formData.buyerRnc) ? 'Válido' : 'Inválido'}
                                                    </span>
                                                )}
                                            </div>
                                            <Input
                                                value={formData.buyerRnc}
                                                onChange={e => setFormData({ ...formData, buyerRnc: e.target.value })}
                                                placeholder="131947532"
                                                className={`bg-white font-mono ${formData.buyerRnc && !validateRNCorCedula(formData.buyerRnc) ? 'border-red-300 focus-visible:ring-red-500' : ''}`}
                                            />
                                        </div>
                                    </div>
                                </div>

                                {/* Sección Comprobantes */}
                                <div className="bg-slate-50/50 p-4 rounded-xl border border-slate-100 space-y-3">
                                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Comprobantes y Fecha</h4>
                                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between">
                                                <Label className="text-xs text-slate-600">NCF (Serie B)</Label>
                                                {formData.ncf && (
                                                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${validateNCF(formData.ncf) ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                                                        {validateNCF(formData.ncf) ? 'Válido' : 'Inválido'}
                                                    </span>
                                                )}
                                            </div>
                                            <Input
                                                value={formData.ncf}
                                                onChange={e => setFormData({ ...formData, ncf: e.target.value })}
                                                placeholder="B0100000001"
                                                className={`bg-white font-mono ${formData.ncf && !validateNCF(formData.ncf) ? 'border-red-300 focus-visible:ring-red-500' : ''}`}
                                            />
                                        </div>
                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between">
                                                <Label className="text-xs text-slate-600 font-medium text-blue-600">e-NCF (Serie E)</Label>
                                                {formData.eNcf && (
                                                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${validateENCF(formData.eNcf) ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                                                        {validateENCF(formData.eNcf) ? 'Válido' : 'Inválido'}
                                                    </span>
                                                )}
                                            </div>
                                            <Input
                                                value={formData.eNcf}
                                                onChange={e => setFormData({ ...formData, eNcf: e.target.value })}
                                                placeholder="E310000000001"
                                                className={`bg-white font-mono ${formData.eNcf && !validateENCF(formData.eNcf) ? 'border-red-300 focus-visible:ring-red-500' : 'border-blue-200 focus-visible:ring-blue-500'}`}
                                            />
                                        </div>
                                        <div className="space-y-1.5">
                                            <Label className="text-xs text-slate-600">Cód. Seguridad e-CF</Label>
                                            <Input
                                                value={formData.securityCode}
                                                onChange={e => setFormData({ ...formData, securityCode: e.target.value })}
                                                placeholder="6 dígitos/letras"
                                                className="bg-white font-mono"
                                            />
                                        </div>
                                        <div className="space-y-1.5">
                                            <Label className="text-xs text-slate-600">Fecha Emisión</Label>
                                            <Input
                                                type="date"
                                                value={formData.date}
                                                onChange={e => setFormData({ ...formData, date: e.target.value })}
                                                className="bg-white"
                                            />
                                        </div>
                                    </div>
                                </div>

                                {/* Sub-sección condicional: Combustible o CAPEX */}
                                {formData.expenseType === "COMBUSTIBLE" && (
                                    <div className="bg-rose-50/70 p-4 rounded-xl border border-rose-200 space-y-2">
                                        <h4 className="text-xs font-bold uppercase tracking-wider text-rose-800">Datos de Combustible / Flotilla</h4>
                                        <div className="grid grid-cols-3 gap-3">
                                            <div className="space-y-1">
                                                <Label className="text-xs text-rose-900">Placa Vehículo</Label>
                                                <Input
                                                    value={formData.vehiclePlate}
                                                    onChange={e => setFormData({ ...formData, vehiclePlate: e.target.value.toUpperCase() })}
                                                    placeholder="L-123456"
                                                    className="bg-white font-mono h-8 text-xs"
                                                />
                                            </div>
                                            <div className="space-y-1">
                                                <Label className="text-xs text-rose-900">Galones</Label>
                                                <Input
                                                    type="number"
                                                    step="0.01"
                                                    value={formData.fuelGallons || ""}
                                                    onChange={e => setFormData({ ...formData, fuelGallons: Number(e.target.value) })}
                                                    placeholder="0.00"
                                                    className="bg-white h-8 text-xs"
                                                />
                                            </div>
                                            <div className="space-y-1">
                                                <Label className="text-xs text-rose-900">Kilometraje (Km)</Label>
                                                <Input
                                                    type="number"
                                                    value={formData.odometerKm || ""}
                                                    onChange={e => setFormData({ ...formData, odometerKm: Number(e.target.value) })}
                                                    placeholder="Ej: 45200"
                                                    className="bg-white h-8 text-xs"
                                                />
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {formData.expenseType === "CAPEX_EQUIPO" && (
                                    <div className="bg-amber-50/70 p-4 rounded-xl border border-amber-200 space-y-3">
                                        <div className="flex items-center justify-between">
                                            <h4 className="text-xs font-bold uppercase tracking-wider text-amber-800">Datos del Activo Fijo (CAPEX)</h4>
                                            <span className="text-[11px] font-mono font-bold text-amber-900 bg-amber-100 px-2 py-0.5 rounded-full">
                                                Cuota Depreciación: RD$ {((invTotal + expTotal) / Math.max(1, formData.estimatedUsefulMonths || 60)).toFixed(2)} / mes
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-3 gap-3">
                                            <div className="space-y-1">
                                                <Label className="text-xs text-amber-900">Marca / Modelo</Label>
                                                <Input
                                                    value={formData.assetModel}
                                                    onChange={e => setFormData({ ...formData, assetModel: e.target.value })}
                                                    placeholder="Ej: Split Inverter 18k BTU"
                                                    className="bg-white h-8 text-xs"
                                                />
                                            </div>
                                            <div className="space-y-1">
                                                <Label className="text-xs text-amber-900">No. Serie</Label>
                                                <Input
                                                    value={formData.serialNumber}
                                                    onChange={e => setFormData({ ...formData, serialNumber: e.target.value })}
                                                    placeholder="SN-..."
                                                    className="bg-white font-mono h-8 text-xs"
                                                />
                                            </div>
                                            <div className="space-y-1">
                                                <Label className="text-xs text-amber-900">Vida Útil (Meses)</Label>
                                                <Input
                                                    type="number"
                                                    value={formData.estimatedUsefulMonths}
                                                    onChange={e => setFormData({ ...formData, estimatedUsefulMonths: Number(e.target.value) })}
                                                    className="bg-white h-8 text-xs"
                                                />
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2.5 pt-2 border-t border-amber-200/80">
                                            <Switch
                                                checked={formData.syncCapexToCostStructure}
                                                onCheckedChange={v => setFormData({ ...formData, syncCapexToCostStructure: v })}
                                            />
                                            <span className="text-xs font-semibold text-amber-900">
                                                Sincronizar amortización mensual automáticamente en Estructura de Costos & Tarifa por Hora
                                            </span>
                                        </div>
                                    </div>
                                )}

                                {/* Sección Pago y Estado */}
                                <div className="bg-slate-50/50 p-4 rounded-xl border border-slate-100 space-y-3">
                                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Método y Estado</h4>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                        <div className="space-y-1.5">
                                            <Label className="text-xs text-slate-600">Método de Pago</Label>
                                            <Select
                                                value={formData.paymentMethod}
                                                onValueChange={(val: any) => setFormData({ ...formData, paymentMethod: val })}
                                            >
                                                <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="CASH">Efectivo (01)</SelectItem>
                                                    <SelectItem value="CARD">Tarjeta Crédito/Débito (03)</SelectItem>
                                                    <SelectItem value="TRANSFER">Transferencia / Cheque (02)</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-1.5">
                                            <Label className="text-xs text-slate-600">Estado de Factura Electrónica</Label>
                                            <Select
                                                value={formData.status}
                                                onValueChange={(val: string) => setFormData({ ...formData, status: val })}
                                            >
                                                <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="ACEPTADA">ACEPTADA (Válida)</SelectItem>
                                                    <SelectItem value="PENDIENTE">PENDIENTE</SelectItem>
                                                    <SelectItem value="RECHAZADA">RECHAZADA</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Items Review */}
                            <div className="space-y-3">
                                <Label>Revisión de Líneas de Detalle (Sin ITBIS unitario)</Label>
                                {formData.items.map((item, idx) => (
                                    <div key={idx} className={`p-3 rounded-lg border flex flex-col gap-2 ${item.isInventory ? 'bg-green-50 border-green-200' : 'bg-gray-50 border-gray-200'}`}>
                                        <div className="flex justify-between items-start">
                                            <Input
                                                value={item.description}
                                                onChange={e => updateItem(idx, { description: e.target.value })}
                                                className="h-8 text-sm font-medium w-full mr-2"
                                                placeholder="Descripción del item"
                                            />
                                            <Button variant="ghost" size="icon" className="h-8 w-8 text-red-400" onClick={() => {
                                                const newItems = formData.items.filter((_, i) => i !== idx);
                                                setFormData({ ...formData, items: newItems });
                                            }}>
                                                <Trash2 className="h-3 w-3" />
                                            </Button>
                                        </div>

                                        <div className="flex justify-between items-center gap-2">
                                            <div className="flex items-center gap-2 text-sm">
                                                <div className="flex items-center">
                                                    <span className="text-xs text-gray-500 mr-1">Cant:</span>
                                                    <Input type="number" step="0.01" className="w-16 h-8" value={item.quantity} onChange={e => updateItem(idx, { quantity: Number(e.target.value) })} />
                                                </div>
                                                <span className="text-gray-400">x</span>
                                                <div className="flex items-center">
                                                    <span className="text-xs text-gray-500 mr-1">Precio Unit:</span>
                                                    <Input type="number" step="0.01" className="w-24 h-8" value={item.unitPrice} onChange={e => updateItem(idx, { unitPrice: Number(e.target.value) })} />
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <span className="font-bold min-w-[60px] text-right">${(item.quantity * item.unitPrice).toLocaleString("es-DO", { minimumFractionDigits: 2 })}</span>
                                                <div
                                                    onClick={() => toggleItemType(idx)}
                                                    className={`cursor-pointer px-3 py-1 rounded-full text-[10px] font-bold transition-all select-none uppercase tracking-wider ${item.isInventory ? 'bg-green-500 text-white shadow-green-200' : 'bg-gray-300 text-gray-700'}`}
                                                >
                                                    {item.isInventory ? 'Material / Inv' : 'Gasto / Viático'}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                                <Button variant="outline" size="sm" onClick={() => setFormData(prev => ({ ...prev, items: [...prev.items, { description: "", quantity: 1, unitPrice: 0, total: 0, isInventory: false }] }))}>
                                    <Plus className="h-3 w-3 mr-1" /> Agregar Línea Manual
                                </Button>
                            </div>

                            {/* Summary & Inventory Toggle */}
                            <div className="space-y-4 pt-4 border-t">
                                <div className="flex flex-col gap-2">
                                    <div className="flex justify-between text-sm">
                                        <span className="text-gray-500">Subtotal Neto (Items):</span>
                                        <span className="font-mono font-semibold">${(invTotal + expTotal).toLocaleString("es-DO", { minimumFractionDigits: 2 })}</span>
                                    </div>
                                    <div className="flex justify-between text-sm items-center">
                                        <span className="text-gray-500">ITBIS + Impuestos (Propina/ISC):</span>
                                        <Input
                                            type="number"
                                            step="0.01"
                                            className="w-28 h-8 text-right font-mono"
                                            value={formData.tax}
                                            onChange={e => setFormData({ ...formData, tax: Number(e.target.value) })}
                                        />
                                    </div>
                                    {(formData.propinaLegal > 0 || formData.isc > 0 || formData.otherTaxes > 0) && (
                                        <div className="text-[11px] text-slate-500 flex justify-end gap-3 font-mono">
                                            {formData.propinaLegal > 0 && <span>Propina 10%: RD$ {formData.propinaLegal.toFixed(2)}</span>}
                                            {formData.isc > 0 && <span>ISC: RD$ {formData.isc.toFixed(2)}</span>}
                                            {formData.otherTaxes > 0 && <span>Otros Imp.: RD$ {formData.otherTaxes.toFixed(2)}</span>}
                                        </div>
                                    )}
                                    <div className="flex justify-between text-xl font-bold border-t pt-2 mt-2">
                                        <span>TOTAL FACTURA ({formData.currency}):</span>
                                        <span className="font-mono">${(invTotal + expTotal + (formData.tax || 0)).toLocaleString("es-DO", { minimumFractionDigits: 2 })}</span>
                                    </div>
                                </div>

                                {invTotal > 0 && (
                                    <div className="bg-blue-50 p-4 rounded-lg flex items-start gap-3 border border-blue-100">
                                        <Switch
                                            checked={formData.addToInventory}
                                            onCheckedChange={v => setFormData({ ...formData, addToInventory: v })}
                                        />
                                        <div className="space-y-2 w-full">
                                            <Label className="font-bold text-blue-900 cursor-pointer" onClick={() => setFormData(prev => ({ ...prev, addToInventory: !prev.addToInventory }))}>
                                                Ingresar Materiales Sobrantes a Inventario
                                            </Label>
                                            <p className="text-xs text-blue-700">
                                                Se crearán movimientos de ENTRADA para los {formData.items.filter(i => i.isInventory).length} items marcados.
                                            </p>
                                            {formData.addToInventory && (
                                                <div className="pt-2">
                                                    <Select value={formData.targetLocationId} onValueChange={v => setFormData({ ...formData, targetLocationId: v })}>
                                                        <SelectTrigger className="h-9 bg-white border-blue-200"><SelectValue placeholder="Seleccionar Almacén / Vehículo..." /></SelectTrigger>
                                                        <SelectContent>
                                                            {locations.map(l => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
                                                        </SelectContent>
                                                    </Select>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>

                            <Button onClick={handleSave} disabled={saving} className="w-full h-12 text-lg font-bold shadow-lg" size="lg">
                                {saving ? <Loader2 className="animate-spin mr-2" /> : <CheckCircle2 className="mr-2" />}
                                Guardar Compra Completa
                            </Button>
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            {/* List View of past purchases */}
            {purchases.length > 0 && (
                <div className="space-y-3">
                    <h3 className="font-semibold text-gray-700 flex items-center gap-2 text-sm uppercase">
                        <ShoppingCart className="h-4 w-4" /> Compras Registradas
                    </h3>
                    <div className="space-y-3">
                        {purchases.map(p => {
                            const getFormattedDate = (timestampOrDate: any) => {
                                if (!timestampOrDate) return null;
                                if (timestampOrDate.seconds) {
                                    return new Date(timestampOrDate.seconds * 1000).toLocaleDateString("es-DO", { year: 'numeric', month: '2-digit', day: '2-digit' });
                                }
                                if (timestampOrDate instanceof Date) {
                                    return timestampOrDate.toLocaleDateString("es-DO", { year: 'numeric', month: '2-digit', day: '2-digit' });
                                }
                                if (typeof timestampOrDate === "string") {
                                    return new Date(timestampOrDate).toLocaleDateString("es-DO", { year: 'numeric', month: '2-digit', day: '2-digit' });
                                }
                                return null;
                            };

                            const emissionDateStr = getFormattedDate(p.date);
                            const registerDateStr = getFormattedDate(p.createdAt);
                            
                            const statusStyle = p.status === "RECHAZADA"
                                ? "bg-red-50 text-red-700 border-red-200"
                                : p.status === "PENDIENTE"
                                    ? "bg-amber-50 text-amber-700 border-amber-200"
                                    : "bg-green-50 text-green-700 border-green-200"; // ACEPTADA

                            return (
                                <Card key={p.id} className="overflow-hidden border border-slate-100 hover:shadow-md transition-shadow">
                                    <CardContent className="p-4 space-y-3">
                                        <div className="flex justify-between items-start">
                                            <div className="space-y-1">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <div className="font-bold text-slate-900 text-base">{p.providerName || "Proveedor No Definido"}</div>
                                                    {p.documentKind && FISCAL_DOCUMENT_LABELS[p.documentKind] && (
                                                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                                            {FISCAL_DOCUMENT_LABELS[p.documentKind]}
                                                        </span>
                                                    )}
                                                    {p.costSubcategory && (
                                                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700">
                                                            {p.costSubcategory}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                                                    <span>RNC: <strong className="font-mono">{p.rnc || "N/D"}</strong></span>
                                                    <span className="text-slate-300">•</span>
                                                    <span>Para: <strong>{p.buyerName || "HECHO SRL"}</strong> ({p.buyerRnc || "131947532"})</span>
                                                    {p.dgiiData?.taxType && (
                                                        <>
                                                            <span className="text-slate-300">•</span>
                                                            <span className="text-indigo-600 font-semibold">606: Tipo {p.dgiiData.taxType}</span>
                                                        </>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="text-right space-y-1">
                                                <div className="font-bold text-lg text-slate-900">${p.total.toLocaleString("es-DO", { minimumFractionDigits: 2 })}</div>
                                                <div className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">{p.paymentMethod === "CASH" ? "Efectivo" : p.paymentMethod === "CARD" ? "Tarjeta" : "Transferencia"}</div>
                                            </div>
                                        </div>

                                        {/* Comprobantes & Estado */}
                                        <div className="flex flex-wrap gap-2 items-center justify-between border-t pt-3">
                                            <div className="flex flex-wrap gap-2">
                                                {p.eNcf ? (
                                                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-50 text-blue-700 border border-blue-100">
                                                        e-NCF: {p.eNcf}
                                                    </span>
                                                ) : null}
                                                {p.ncf ? (
                                                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-slate-50 text-slate-700 border border-slate-100">
                                                        NCF: {p.ncf}
                                                    </span>
                                                ) : null}
                                                {!p.eNcf && !p.ncf ? (
                                                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-600 border border-amber-100">
                                                        Sin Comprobante Fiscal
                                                    </span>
                                                ) : null}
                                            </div>

                                            <div className="flex items-center gap-2">
                                                {p.status && (
                                                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${statusStyle} uppercase tracking-wide flex items-center gap-1`}>
                                                        <span className="w-1.5 h-1.5 rounded-full bg-current"></span>
                                                        {p.status}
                                                    </span>
                                                )}
                                                <span className="text-[11px] text-slate-500 font-medium">
                                                    {emissionDateStr ? `Emitida: ${emissionDateStr}` : (registerDateStr ? `Reg: ${registerDateStr}` : "Sin fecha")}
                                                </span>
                                            </div>
                                        </div>

                                        {/* Acciones de Foto y Detalles de Items */}
                                        <div className="flex items-center justify-between pt-2 border-t border-slate-100 flex-wrap gap-2">
                                            <span className="text-xs text-slate-400">{p.items?.length || 0} {p.items?.length === 1 ? 'item' : 'items'} registrados</span>
                                            
                                            <div className="flex items-center gap-2">
                                                {p.evidenceUrls && p.evidenceUrls.length > 0 && (
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() => setSelectedPurchaseForPrint(p)}
                                                        className="h-8 gap-1.5 text-xs font-semibold text-blue-700 border-blue-200 hover:bg-blue-50 rounded-xl"
                                                    >
                                                        <Printer className="w-3.5 h-3.5 text-blue-600" />
                                                        <span>🖨️ Imprimir / Descargar Limpio</span>
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    </CardContent>
                                </Card>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* Modal de Impresión con Ahorro de Tinta */}
            <ReceiptPrintModal
                open={!!selectedPurchaseForPrint}
                onOpenChange={(open) => !open && setSelectedPurchaseForPrint(null)}
                purchase={selectedPurchaseForPrint}
                ticketNumber={ticketNumber}
            />
        </div>
    );
}
