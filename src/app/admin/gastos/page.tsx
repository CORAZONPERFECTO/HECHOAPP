"use client";
import { RoleGuard } from "@/components/auth/role-guard";

import { authFetch } from "@/lib/api-client";
import { useState, useEffect } from "react";
import { collection, query, getDocs, orderBy, getDoc, doc, addDoc, updateDoc, deleteDoc, Timestamp } from "firebase/firestore";
import { db, auth, storage } from "@/lib/firebase";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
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
import { Ticket } from "@/types/schema";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { 
    Loader2, 
    Download, 
    ExternalLink, 
    Image as ImageIcon, 
    FileText, 
    Printer, 
    QrCode, 
    Plus, 
    RefreshCw, 
    CheckCircle2, 
    Fuel, 
    Building2, 
    Layers, 
    FileSpreadsheet,
    Zap,
    Send,
    Camera,
    AlertCircle,
    Sparkles,
    Upload,
    X,
    AlertTriangle,
    Pencil,
    ShieldCheck,
    Trash2
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CentroCostosTab } from "@/components/finance/centro-costos-tab";
import { ReceiptPrintModal } from "@/components/finance/receipt-print-modal";
import { DgiiQrScanner, DgiiQrParseResult } from "@/components/finance/dgii-qr-scanner";
import { exportFormato606Txt, exportFormato606Excel, buildFormato606 } from "@/lib/dgii-tax-service";
import {
    checkDuplicatePurchase,
    mergeAiWithDgiiQr,
    registerCapexAmortizationInCostStructure,
    tryDecodeDgiiQrFromImageFile
} from "@/lib/fiscal-audit-service";

interface PurchaseWithClient extends Purchase {
    clientName?: string;
    userName?: string;
}

function GastosPageContent() {
    const [purchases, setPurchases] = useState<PurchaseWithClient[]>([]);
    const [loading, setLoading] = useState(true);
    const [selectedImage, setSelectedImage] = useState<string | null>(null);
    const [selectedPurchaseForPrint, setSelectedPurchaseForPrint] = useState<PurchaseWithClient | null>(null);
    const [activeTab, setActiveTab] = useState("tickets");

    // QR & New Expense Modal
    const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
    const [isNewExpenseOpen, setIsNewExpenseOpen] = useState(false);
    const [isAlegraSyncing, setIsAlegraSyncing] = useState(false);
    const [receiptFile, setReceiptFile] = useState<File | null>(null);
    const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
    const [analyzingReceipt, setAnalyzingReceipt] = useState(false);
    const [savingExpense, setSavingExpense] = useState(false);

    // Mejora 5: Estado para Edición y Auditoría Fiscal Lado a Lado
    const [editingPurchase, setEditingPurchase] = useState<PurchaseWithClient | null>(null);
    const [savingAudit, setSavingAudit] = useState(false);
    const [editForm, setEditForm] = useState({
        expenseType: "OPEX_TICKET" as ExpenseType,
        documentKind: "ECF_CREDITO_FISCAL" as FiscalDocumentKind,
        costCategory: "MATERIALES_DIRECTOS" as CostCategoryCode,
        costSubcategory: "",
        dgiiTaxType: "09" as Dgii606TaxType,
        providerName: "",
        rnc: "",
        eNcf: "",
        ncf: "",
        securityCode: "",
        date: "",
        paymentMethod: "CARD" as "CASH" | "TRANSFER" | "CARD",
        subtotal: 0,
        tax: 0,
        propinaLegal: 0,
        isc: 0,
        total: 0,
        notes: "",
        verifiedFor606: false,
        items: [] as PurchaseItem[]
    });

    // Form state for creating expense
    const [expenseForm, setExpenseForm] = useState({
        expenseType: "OPEX_TICKET" as ExpenseType,
        documentKind: "ECF_CREDITO_FISCAL" as FiscalDocumentKind,
        costCategory: "MATERIALES_DIRECTOS" as CostCategoryCode,
        costSubcategory: "Materiales e Insumos HVAC",
        dgiiTaxType: "09" as Dgii606TaxType,
        providerName: "",
        rnc: "",
        eNcf: "",
        ncf: "",
        securityCode: "",
        buyerRnc: "131947532",
        buyerName: "HECHO SRL",
        date: new Date().toISOString().split("T")[0],
        currency: "DOP" as "DOP" | "USD",
        subtotal: 0,
        tax: 0,
        propinaLegal: 0,
        isc: 0,
        otherTaxes: 0,
        total: 0,
        paymentMethod: "CARD" as 'CASH' | 'TRANSFER' | 'CARD',
        ticketId: "",
        ticketNumber: "",
        notes: "",
        assetCategory: "HVAC_EQUIPMENT" as "HVAC_EQUIPMENT" | "HEAVY_TOOL" | "VEHICLE" | "OFFICE_TECH",
        assetModel: "",
        serialNumber: "",
        estimatedUsefulMonths: 60,
        syncCapexToCostStructure: true,
        qrVerified: false,
        vehiclePlate: "",
        fuelGallons: 0,
        odometerKm: 0,
        items: [] as PurchaseItem[],
        warnings: [] as string[],
        confidence: "HIGH" as "HIGH" | "MEDIUM" | "LOW"
    });

    useEffect(() => {
        fetchPurchases();
    }, []);

    const fetchPurchases = async () => {
        setLoading(true);
        try {
            const q = query(collection(db, "purchases"), orderBy("createdAt", "desc"));
            const querySnapshot = await getDocs(q);
            const fetchedPurchases: PurchaseWithClient[] = [];
            
            for (const docSnap of querySnapshot.docs) {
                const purchaseData = { id: docSnap.id, ...docSnap.data() } as PurchaseWithClient;
                
                if (purchaseData.ticketId) {
                    const ticketDoc = await getDoc(doc(db, "tickets", purchaseData.ticketId));
                    if (ticketDoc.exists()) {
                        const ticketData = ticketDoc.data() as Ticket;
                        purchaseData.clientName = ticketData.clientName;
                        if (!purchaseData.ticketNumber) {
                            purchaseData.ticketNumber = ticketData.ticketNumber || ticketData.id?.slice(0, 8);
                        }
                    }
                }
                
                if (purchaseData.createdByUserId) {
                    const userDoc = await getDoc(doc(db, "users", purchaseData.createdByUserId));
                    if (userDoc.exists()) {
                        purchaseData.userName = userDoc.data().name || userDoc.data().email;
                    }
                }
                
                fetchedPurchases.push(purchaseData);
            }
            
            setPurchases(fetchedPurchases);
        } catch (error) {
            console.error("Error al cargar gastos:", error);
        } finally {
            setLoading(false);
        }
    };

    const handleQrScanSuccess = async (result: DgiiQrParseResult) => {
        setIsQrScannerOpen(false);
        const dupCheck = await checkDuplicatePurchase({
            eNcf: result.eNcf,
            ncf: result.ncf,
            rnc: result.rncEmisor,
            date: result.issueDate,
            total: result.totalAmount
        });
        setExpenseForm(prev => ({
            ...prev,
            rnc: result.rncEmisor || prev.rnc,
            eNcf: result.eNcf || prev.eNcf,
            ncf: result.ncf || prev.ncf,
            securityCode: result.securityCode || prev.securityCode,
            total: result.totalAmount || prev.total,
            tax: result.taxAmount || prev.tax,
            subtotal: (result.totalAmount && result.taxAmount) ? (result.totalAmount - result.taxAmount) : prev.subtotal,
            qrVerified: true,
            warnings: dupCheck.isDuplicate && dupCheck.message ? [dupCheck.message] : prev.warnings,
            notes: result.securityCode ? `Código Seguridad e-CF: ${result.securityCode}` : prev.notes
        }));
        setIsNewExpenseOpen(true);
    };

    const handleAnalyzeReceiptPhoto = async (fileToAnalyze: File) => {
        setAnalyzingReceipt(true);
        try {
            const { compressImage } = await import("@/lib/image-utils");
            let compressedBlob: Blob = fileToAnalyze;
            try {
                compressedBlob = await compressImage(fileToAnalyze, 1600, 0.85);
            } catch {
                compressedBlob = fileToAnalyze;
            }

            const { analyzeReceiptAction } = await import("@/app/actions/analyze-receipt");
            const reqData = new FormData();
            reqData.append("file", compressedBlob, fileToAnalyze.name);
            reqData.append("idToken", (await auth.currentUser?.getIdToken()) || "");

            // Mejora 2: Fusión simultánea de QR DGII + IA Gemini
            const [result, qrDecoded] = await Promise.all([
                analyzeReceiptAction(reqData),
                tryDecodeDgiiQrFromImageFile(fileToAnalyze)
            ]);

            if (!result.success || !result.data) {
                throw new Error(result.error || "No se pudo extraer información de la factura");
            }

            const d = mergeAiWithDgiiQr(result.data, qrDecoded);

            // Mejora 1: Detección automática de comprobante duplicado
            const dupCheck = await checkDuplicatePurchase({
                eNcf: d.eNcf || d.eNCF,
                ncf: d.ncf,
                rnc: d.rnc || d.rncEmisor,
                date: d.date,
                total: d.total
            });

            const combinedWarnings = [...(d.warnings || [])];
            if (dupCheck.isDuplicate && dupCheck.message) {
                combinedWarnings.unshift(`🚨 ${dupCheck.message}`);
            }

            setExpenseForm(prev => ({
                ...prev,
                expenseType: d.expenseType || prev.expenseType,
                documentKind: d.documentKind || "ECF_CREDITO_FISCAL",
                costCategory: d.costCategory || "MATERIALES_DIRECTOS",
                costSubcategory: d.costSubcategory || "Materiales e Insumos HVAC",
                dgiiTaxType: d.dgiiTaxType || "09",
                providerName: d.providerName || d.provider || prev.providerName,
                rnc: d.rnc || d.rncEmisor || prev.rnc,
                eNcf: d.eNcf || d.eNCF || "",
                ncf: d.ncf || "",
                securityCode: d.securityCode || "",
                buyerRnc: d.buyerRnc || "131947532",
                buyerName: d.buyerName || "HECHO SRL",
                date: d.date || prev.date,
                currency: d.currency || "DOP",
                paymentMethod: d.paymentMethod || prev.paymentMethod,
                subtotal: d.subtotal || 0,
                tax: d.tax || 0,
                propinaLegal: d.propinaLegal || 0,
                isc: d.isc || 0,
                otherTaxes: d.otherTaxes || 0,
                total: d.total || 0,
                notes: d.summaryNotes || prev.notes,
                assetCategory: d.assetDetails?.assetCategory || prev.assetCategory,
                assetModel: [d.assetDetails?.brand, d.assetDetails?.assetModel].filter(Boolean).join(" ") || prev.assetModel,
                serialNumber: d.assetDetails?.serialNumber || prev.serialNumber,
                estimatedUsefulMonths: d.assetDetails?.estimatedUsefulMonths || prev.estimatedUsefulMonths,
                syncCapexToCostStructure: true,
                qrVerified: d.qrVerified || false,
                vehiclePlate: d.fuelDetails?.vehiclePlate || prev.vehiclePlate,
                fuelGallons: d.fuelDetails?.fuelGallons || prev.fuelGallons,
                odometerKm: d.fuelDetails?.odometerKm || prev.odometerKm,
                items: (d.items || []).map(it => ({
                    description: it.description,
                    quantity: it.quantity,
                    unitPrice: it.unitPrice,
                    tax: it.tax || 0,
                    total: it.total,
                    isInventory: it.isInventory,
                    classification: it.classification
                })),
                warnings: combinedWarnings,
                confidence: d.confidence || "HIGH"
            }));
        } catch (err: any) {
            console.error(err);
            alert("Error analizando factura con IA: " + (err.message || "Intente nuevamente"));
        } finally {
            setAnalyzingReceipt(false);
        }
    };

    const handleCreateExpense = async (e: React.FormEvent) => {
        e.preventDefault();
        const user = auth.currentUser;
        if (!user) return;

        setSavingExpense(true);
        try {
            // Mejora 1: Verificación anti-duplicado antes de guardar
            const dupCheck = await checkDuplicatePurchase({
                eNcf: expenseForm.eNcf,
                ncf: expenseForm.ncf,
                rnc: expenseForm.rnc,
                date: expenseForm.date,
                total: expenseForm.total
            });
            if (dupCheck.isDuplicate && dupCheck.message) {
                const confirmSave = window.confirm(`${dupCheck.message}\n\n¿Deseas registrarlo de todas formas?`);
                if (!confirmSave) {
                    setSavingExpense(false);
                    return;
                }
            }

            let uploadedReceiptUrl = "";
            if (receiptFile) {
                try {
                    const cleanName = (receiptFile.name || "factura.jpg").replace(/[^a-zA-Z0-9._-]/g, "_");
                    const storageRef = ref(storage, `receipts/admin/${Date.now()}_${cleanName}`);
                    await uploadBytes(storageRef, receiptFile);
                    uploadedReceiptUrl = await getDownloadURL(storageRef);
                } catch (upErr) {
                    console.warn("Error subiendo imagen de soporte:", upErr);
                }
            }

            const parsedDate = expenseForm.date ? new Date(expenseForm.date + "T12:00:00") : new Date();
            const netSub = Number(expenseForm.subtotal || (expenseForm.total - expenseForm.tax));

            // Mejora 3: Si es CAPEX_EQUIPO, sincronizar cuota mensual en Estructura de Costos
            let amortizationCostId: string | null = null;
            if (expenseForm.expenseType === "CAPEX_EQUIPO" && expenseForm.syncCapexToCostStructure && Number(expenseForm.total) > 0) {
                amortizationCostId = await registerCapexAmortizationInCostStructure({
                    providerName: expenseForm.providerName || "Proveedor CAPEX",
                    assetModel: expenseForm.assetModel || expenseForm.items[0]?.description || "Activo / Equipo",
                    serialNumber: expenseForm.serialNumber || undefined,
                    totalAmount: netSub > 0 ? netSub : Number(expenseForm.total),
                    estimatedUsefulMonths: Number(expenseForm.estimatedUsefulMonths || 60),
                    ncf: expenseForm.eNcf || expenseForm.ncf || undefined,
                    userId: user.uid,
                    userName: user.displayName || user.email || "Administrador"
                });
            }

            const newPurchaseData: any = {
                expenseType: expenseForm.expenseType,
                documentKind: expenseForm.documentKind,
                costCategory: expenseForm.costCategory,
                costSubcategory: expenseForm.costSubcategory,
                providerName: expenseForm.providerName || "Proveedor General",
                rnc: expenseForm.rnc,
                eNcf: expenseForm.eNcf,
                ncf: expenseForm.ncf,
                buyerRnc: expenseForm.buyerRnc || "131947532",
                buyerName: expenseForm.buyerName || "HECHO SRL",
                status: "ACEPTADA",
                date: Timestamp.fromDate(parsedDate),
                currency: expenseForm.currency,
                subtotal: netSub,
                tax: Number(expenseForm.tax),
                propinaLegal: Number(expenseForm.propinaLegal || 0),
                isc: Number(expenseForm.isc || 0),
                otherTaxes: Number(expenseForm.otherTaxes || 0),
                total: Number(expenseForm.total),
                paymentMethod: expenseForm.paymentMethod,
                ticketId: expenseForm.ticketId || "",
                ticketNumber: expenseForm.ticketNumber || "",
                notes: expenseForm.notes,
                evidenceUrls: uploadedReceiptUrl ? [uploadedReceiptUrl] : [],
                qrVerified: expenseForm.qrVerified || false,
                verifiedFor606: true,
                ...(amortizationCostId ? { amortizationCostId } : {}),
                dgiiData: {
                    rncEmisor: expenseForm.rnc || undefined,
                    rncComprador: expenseForm.buyerRnc || "131947532",
                    eNcf: expenseForm.eNcf || undefined,
                    ncf: expenseForm.ncf || undefined,
                    documentKind: expenseForm.documentKind,
                    securityCode: expenseForm.securityCode || undefined,
                    taxType: expenseForm.dgiiTaxType,
                    propinaLegal: Number(expenseForm.propinaLegal || 0),
                    isc: Number(expenseForm.isc || 0),
                    otherTaxes: Number(expenseForm.otherTaxes || 0),
                    paymentMethodCode: expenseForm.paymentMethod === "CASH" ? "01" : expenseForm.paymentMethod === "TRANSFER" ? "02" : "03"
                },
                createdByUserId: user.uid,
                createdAt: Timestamp.now(),
                items: expenseForm.items.length > 0 ? expenseForm.items : [
                    {
                        description: expenseForm.providerName ? `Compra ${expenseForm.providerName}` : "Gasto general",
                        quantity: 1,
                        unitPrice: netSub,
                        total: netSub,
                        isInventory: expenseForm.expenseType === "OPEX_TICKET"
                    }
                ]
            };

            if (expenseForm.expenseType === "CAPEX_EQUIPO") {
                newPurchaseData.assetDetails = {
                    assetCategory: expenseForm.assetCategory,
                    assetModel: expenseForm.assetModel,
                    serialNumber: expenseForm.serialNumber,
                    estimatedUsefulMonths: Number(expenseForm.estimatedUsefulMonths || 60),
                    monthlyDepreciation: Number(expenseForm.total) / Number(expenseForm.estimatedUsefulMonths || 60)
                };
            }

            if (expenseForm.expenseType === "COMBUSTIBLE") {
                newPurchaseData.vehicleDetails = {
                    vehiclePlate: expenseForm.vehiclePlate,
                    fuelGallons: Number(expenseForm.fuelGallons),
                    odometerKm: Number(expenseForm.odometerKm)
                };
            }

            await addDoc(collection(db, "purchases"), newPurchaseData);
            setIsNewExpenseOpen(false);
            setReceiptFile(null);
            setReceiptPreview(null);
            await fetchPurchases();
        } catch (error: any) {
            alert("Error al registrar gasto: " + error.message);
        } finally {
            setSavingExpense(false);
        }
    };

    // Mejora 5: Funciones para abrir modal de auditoría/edición fiscal, alternar Verificado 606, guardar y eliminar
    const openEditPurchaseModal = (p: PurchaseWithClient) => {
        const rawDate = p.date || p.createdAt;
        let dateIso = new Date().toISOString().split("T")[0];
        try {
            const d = (rawDate as any)?.toDate ? (rawDate as any).toDate() : new Date(rawDate as any);
            if (!isNaN(d.getTime())) dateIso = d.toISOString().split("T")[0];
        } catch {}

        setEditingPurchase(p);
        setEditForm({
            expenseType: p.expenseType || "OPEX_TICKET",
            documentKind: p.documentKind || "ECF_CREDITO_FISCAL",
            costCategory: p.costCategory || "MATERIALES_DIRECTOS",
            costSubcategory: p.costSubcategory || "Materiales e Insumos HVAC",
            dgiiTaxType: (p.dgiiData?.taxType as Dgii606TaxType) || "09",
            providerName: p.providerName || "",
            rnc: p.rnc || p.dgiiData?.rncEmisor || "",
            eNcf: p.eNcf || p.dgiiData?.eNcf || "",
            ncf: p.ncf || p.dgiiData?.ncf || "",
            securityCode: p.dgiiData?.securityCode || "",
            date: dateIso,
            paymentMethod: p.paymentMethod || "CARD",
            subtotal: Number(p.subtotal || Math.max(0, (p.total || 0) - (p.tax || 0))),
            tax: Number(p.tax || 0),
            propinaLegal: Number(p.propinaLegal || p.dgiiData?.propinaLegal || 0),
            isc: Number(p.isc || p.dgiiData?.isc || 0),
            total: Number(p.total || 0),
            notes: p.notes || "",
            verifiedFor606: Boolean(p.verifiedFor606),
            items: Array.isArray(p.items) && p.items.length > 0 ? p.items.map(it => ({ ...it })) : [
                {
                    description: p.providerName ? `Compra ${p.providerName}` : "Detalle de compra",
                    quantity: 1,
                    unitPrice: Number(p.subtotal || p.total || 0),
                    total: Number(p.subtotal || p.total || 0),
                    isInventory: false
                }
            ]
        });
    };

    const handleToggleVerified606 = async (p: PurchaseWithClient) => {
        const nextVal = !p.verifiedFor606;
        try {
            await updateDoc(doc(db, "purchases", p.id), { verifiedFor606: nextVal });
            setPurchases(prev => prev.map(item => item.id === p.id ? { ...item, verifiedFor606: nextVal } : item));
        } catch (err) {
            console.error("Error actualizando estado 606:", err);
        }
    };

    const handleSaveEditedPurchase = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingPurchase) return;
        setSavingAudit(true);
        try {
            const parsedDate = editForm.date ? new Date(editForm.date + "T12:00:00") : new Date();
            const updatedData: any = {
                expenseType: editForm.expenseType,
                documentKind: editForm.documentKind,
                costCategory: editForm.costCategory,
                costSubcategory: editForm.costSubcategory,
                providerName: editForm.providerName || "Proveedor General",
                rnc: editForm.rnc,
                eNcf: editForm.eNcf,
                ncf: editForm.ncf,
                date: Timestamp.fromDate(parsedDate),
                paymentMethod: editForm.paymentMethod,
                subtotal: Number(editForm.subtotal),
                tax: Number(editForm.tax),
                propinaLegal: Number(editForm.propinaLegal || 0),
                isc: Number(editForm.isc || 0),
                total: Number(editForm.total),
                notes: editForm.notes,
                verifiedFor606: editForm.verifiedFor606,
                items: editForm.items,
                dgiiData: {
                    ...(editingPurchase.dgiiData || {}),
                    rncEmisor: editForm.rnc || undefined,
                    eNcf: editForm.eNcf || undefined,
                    ncf: editForm.ncf || undefined,
                    documentKind: editForm.documentKind,
                    securityCode: editForm.securityCode || undefined,
                    taxType: editForm.dgiiTaxType,
                    propinaLegal: Number(editForm.propinaLegal || 0),
                    isc: Number(editForm.isc || 0),
                    paymentMethodCode: editForm.paymentMethod === "CASH" ? "01" : editForm.paymentMethod === "TRANSFER" ? "02" : "03"
                }
            };

            await updateDoc(doc(db, "purchases", editingPurchase.id), updatedData);
            setEditingPurchase(null);
            await fetchPurchases();
        } catch (err: any) {
            alert("Error guardando cambios fiscales: " + (err.message || "Intente nuevamente"));
        } finally {
            setSavingAudit(false);
        }
    };

    const handleDeletePurchase = async (purchaseId: string) => {
        if (!window.confirm("¿Seguro que deseas eliminar este comprobante permanentemente? Esta acción no se puede deshacer.")) return;
        setSavingAudit(true);
        try {
            await deleteDoc(doc(db, "purchases", purchaseId));
            setEditingPurchase(null);
            setPurchases(prev => prev.filter(p => p.id !== purchaseId));
        } catch (err: any) {
            alert("No se pudo eliminar el comprobante: " + err.message);
        } finally {
            setSavingAudit(false);
        }
    };

    const handleSyncAlegra = async () => {
        setIsAlegraSyncing(true);
        try {
            const res = await authFetch("/api/alegra/sync", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "sync_purchases" })
            });
            const data = await res.json();
            if (data.success) {
                alert("¡Sincronización con Alegra completada exitosamente!");
            } else {
                alert("Aviso de sincronización: " + (data.message || "Verifique credenciales de Alegra"));
            }
        } catch (err: any) {
            alert("Error al sincronizar con Alegra: " + err.message);
        } finally {
            setIsAlegraSyncing(false);
        }
    };

    const formatDate = (timestamp: any) => {
        if (!timestamp) return "Sin fecha";
        const date = timestamp.seconds ? new Date(timestamp.seconds * 1000) : new Date(timestamp);
        return new Intl.DateTimeFormat('es-DO', {
            day: '2-digit', month: 'short', year: 'numeric',
            hour: '2-digit', minute: '2-digit'
        }).format(date);
    };

    const formatMoney = (amount: number) => {
        return new Intl.NumberFormat('es-DO', {
            style: 'currency',
            currency: 'DOP'
        }).format(amount || 0);
    };

    // Filter by Tab
    const filteredPurchases = purchases.filter(p => {
        if (activeTab === "tickets") return !p.expenseType || p.expenseType === "OPEX_TICKET";
        if (activeTab === "capex") return p.expenseType === "CAPEX_EQUIPO";
        if (activeTab === "combustible") return p.expenseType === "COMBUSTIBLE";
        if (activeTab === "dgii-606") return true;
        return true;
    });

    const totalFiltered = filteredPurchases.reduce((acc, p) => acc + (p.total || 0), 0);
    const totalItbisFiltered = filteredPurchases.reduce((acc, p) => acc + (p.tax || 0), 0);

    return (
        <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-6 rounded-3xl shadow-xl">
                <div>
                    <div className="flex items-center gap-2 mb-1">
                        <span className="px-2.5 py-0.5 bg-indigo-500/30 text-indigo-300 text-[10px] font-black rounded-full uppercase tracking-wider border border-indigo-400/30">
                            Gestión Fiscal & Contable 2026
                        </span>
                        <Badge variant="outline" className="text-emerald-400 border-emerald-500/40 text-[10px]">
                            RNC: 131947532
                        </Badge>
                    </div>
                    <h1 className="text-2xl md:text-3xl font-black tracking-tight">Control de Gastos, CAPEX & Formato 606</h1>
                    <p className="text-xs md:text-sm text-slate-300 mt-1">
                        Supervisa compras de tickets, activos depreciables, lectura de QR DGII e-CF y exportación fiscal.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <Button 
                        onClick={() => setIsQrScannerOpen(true)} 
                        className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-2xl shadow-lg gap-2 text-xs h-10"
                    >
                        <QrCode className="w-4 h-4" /> Escanear QR DGII
                    </Button>
                    <Button 
                        onClick={() => setIsNewExpenseOpen(true)} 
                        className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-2xl shadow-lg gap-2 text-xs h-10"
                    >
                        <Plus className="w-4 h-4" /> Registrar Gasto
                    </Button>
                </div>
            </div>

            {/* Metric KPI Cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <Card className="rounded-2xl border-slate-200 shadow-sm">
                    <CardContent className="p-4 space-y-1">
                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                            <Layers className="w-3.5 h-3.5 text-blue-600" /> Total Filtrado
                        </span>
                        <div className="text-xl font-black text-slate-900">{formatMoney(totalFiltered)}</div>
                        <span className="text-[10px] text-slate-400">{filteredPurchases.length} comprobantes</span>
                    </CardContent>
                </Card>

                <Card className="rounded-2xl border-slate-200 shadow-sm">
                    <CardContent className="p-4 space-y-1">
                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                            <Zap className="w-3.5 h-3.5 text-indigo-600" /> ITBIS Facturado
                        </span>
                        <div className="text-xl font-black text-indigo-600">{formatMoney(totalItbisFiltered)}</div>
                        <span className="text-[10px] text-slate-400">Adelanto fiscal 606</span>
                    </CardContent>
                </Card>

                <Card className="rounded-2xl border-slate-200 shadow-sm">
                    <CardContent className="p-4 space-y-1">
                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                            <Building2 className="w-3.5 h-3.5 text-amber-600" /> CAPEX Activos
                        </span>
                        <div className="text-xl font-black text-amber-700">
                            {formatMoney(purchases.filter(p => p.expenseType === "CAPEX_EQUIPO").reduce((acc, p) => acc + (p.total || 0), 0))}
                        </div>
                        <span className="text-[10px] text-slate-400">Equipos & Herramientas</span>
                    </CardContent>
                </Card>

                <Card className="rounded-2xl border-slate-200 shadow-sm">
                    <CardContent className="p-4 space-y-1">
                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                            <Fuel className="w-3.5 h-3.5 text-rose-600" /> Combustible
                        </span>
                        <div className="text-xl font-black text-rose-700">
                            {formatMoney(purchases.filter(p => p.expenseType === "COMBUSTIBLE").reduce((acc, p) => acc + (p.total || 0), 0))}
                        </div>
                        <span className="text-[10px] text-slate-400">Control de Flotilla</span>
                    </CardContent>
                </Card>
            </div>

            {/* Main Tabs */}
            <Tabs value={activeTab} onValueChange={setActiveTab}>
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 mb-4">
                    <TabsList className="bg-white border rounded-2xl p-1 shadow-sm">
                        <TabsTrigger value="tickets" className="rounded-xl text-xs font-bold">OPEX Tickets (Materiales)</TabsTrigger>
                        <TabsTrigger value="capex" className="rounded-xl text-xs font-bold">CAPEX (Equipos & Activos)</TabsTrigger>
                        <TabsTrigger value="combustible" className="rounded-xl text-xs font-bold">Combustible</TabsTrigger>
                        <TabsTrigger value="dgii-606" className="rounded-xl text-xs font-bold flex items-center gap-1">
                            <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-600" /> Formato 606 & Fiscal
                        </TabsTrigger>
                        <TabsTrigger value="centro-costos" className="rounded-xl text-xs font-bold">Estructura Fija</TabsTrigger>
                    </TabsList>

                    <div className="flex items-center gap-2">
                        <Button 
                            onClick={() => exportFormato606Txt(purchases, "131947532")} 
                            variant="outline" 
                            size="sm" 
                            className="rounded-xl text-xs font-bold gap-1 border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                        >
                            <Download className="w-3.5 h-3.5" /> TXT 606 (DGII)
                        </Button>
                        <Button 
                            onClick={() => exportFormato606Excel(purchases, "131947532")} 
                            variant="outline" 
                            size="sm" 
                            className="rounded-xl text-xs font-bold gap-1 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                        >
                            <FileSpreadsheet className="w-3.5 h-3.5" /> Excel 606
                        </Button>
                        <Button 
                            onClick={handleSyncAlegra} 
                            disabled={isAlegraSyncing}
                            variant="outline" 
                            size="sm" 
                            className="rounded-xl text-xs font-bold gap-1 border-blue-200 text-blue-700 hover:bg-blue-50"
                        >
                            {isAlegraSyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />} 
                            Alegra Sync
                        </Button>
                    </div>
                </div>

                <TabsContent value="centro-costos">
                    <CentroCostosTab />
                </TabsContent>

                {/* Table for Tickets, CAPEX, Combustible, DGII-606 */}
                {(activeTab === "tickets" || activeTab === "capex" || activeTab === "combustible" || activeTab === "dgii-606") && (
                    <Card className="border-slate-200 shadow-sm rounded-2xl overflow-hidden">
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader className="bg-slate-50">
                                    <TableRow>
                                        <TableHead>Fecha</TableHead>
                                        <TableHead>Tipo / Comprobante</TableHead>
                                        <TableHead>Ticket / Destino</TableHead>
                                        <TableHead>Proveedor & RNC</TableHead>
                                        <TableHead className="text-right">Subtotal</TableHead>
                                        <TableHead className="text-right">ITBIS</TableHead>
                                        <TableHead className="text-right">Total</TableHead>
                                        <TableHead className="text-center">Soporte</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {loading ? (
                                        <TableRow>
                                            <TableCell colSpan={8} className="h-48 text-center">
                                                <Loader2 className="h-8 w-8 animate-spin mx-auto text-indigo-500" />
                                                <p className="mt-2 text-slate-500 text-xs">Cargando compras y comprobantes fiscales...</p>
                                            </TableCell>
                                        </TableRow>
                                    ) : filteredPurchases.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={8} className="h-32 text-center text-slate-500 text-xs">
                                                No hay gastos registrados en esta categoría.
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        filteredPurchases.map((purchase) => {
                                            const ncfNumber = purchase.eNcf || purchase.ncf || purchase.dgiiData?.eNcf || purchase.dgiiData?.ncf;
                                            const isElectronic = ncfNumber?.toUpperCase().startsWith("E");

                                            return (
                                                <TableRow key={purchase.id} className="hover:bg-slate-50">
                                                    <TableCell className="whitespace-nowrap font-medium text-xs text-slate-600">
                                                        {formatDate(purchase.date || purchase.createdAt)}
                                                    </TableCell>
                                                    <TableCell>
                                                        <div className="flex flex-col gap-0.5">
                                                            <div className="flex items-center gap-1 flex-wrap">
                                                                {isElectronic ? (
                                                                    <Badge className="bg-indigo-100 text-indigo-800 text-[10px] px-1.5 py-0 border-indigo-200">
                                                                        e-CF {ncfNumber}
                                                                    </Badge>
                                                                ) : (
                                                                    <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                                                                        {ncfNumber || "Gasto Menor"}
                                                                    </Badge>
                                                                )}
                                                                {purchase.documentKind && (
                                                                    <span className="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded font-medium">
                                                                        {FISCAL_DOCUMENT_LABELS[purchase.documentKind] || purchase.documentKind}
                                                                    </span>
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleToggleVerified606(purchase)}
                                                                    title="Marcar/Desmarcar como verificado para Formato 606"
                                                                    className={`text-[9px] px-1.5 py-0.5 rounded font-bold border transition-colors ${
                                                                        purchase.verifiedFor606
                                                                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                                                            : "bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100"
                                                                    }`}
                                                                >
                                                                    {purchase.verifiedFor606 ? "✓ 606 OK" : "Pend. 606"}
                                                                </button>
                                                            </div>
                                                            <span className="text-[10px] text-slate-400 font-semibold">
                                                                {purchase.costSubcategory || (
                                                                    purchase.expenseType === "CAPEX_EQUIPO" ? "CAPEX Activo" :
                                                                    purchase.expenseType === "COMBUSTIBLE" ? "Combustible" :
                                                                    purchase.expenseType === "OPEX_GENERAL" ? "OPEX General" : "OPEX Materiales"
                                                                )}
                                                                {purchase.dgiiData?.taxType && ` • 606: ${purchase.dgiiData.taxType}`}
                                                            </span>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell>
                                                        {purchase.ticketId ? (
                                                            <div>
                                                                <a href={`/tickets/${purchase.ticketId}`} className="text-xs font-bold text-blue-700 hover:underline flex items-center gap-1" target="_blank">
                                                                    #{purchase.ticketNumber || 'Ticket'}
                                                                    <ExternalLink className="h-3 w-3" />
                                                                </a>
                                                                <div className="text-[11px] text-slate-500 truncate max-w-[150px]">
                                                                    {purchase.clientName || 'Cliente'}
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            <span className="text-xs text-slate-500">Operación Central</span>
                                                        )}
                                                    </TableCell>
                                                    <TableCell>
                                                        <div className="font-semibold text-xs text-slate-900">{purchase.providerName || 'No especificado'}</div>
                                                        {purchase.rnc && (
                                                            <div className="text-[10px] font-mono text-slate-500">RNC: {purchase.rnc}</div>
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-right text-xs font-mono text-slate-600">
                                                        {formatMoney(purchase.subtotal || (purchase.total - purchase.tax))}
                                                    </TableCell>
                                                    <TableCell className="text-right text-xs font-mono text-indigo-700 font-semibold">
                                                        {formatMoney(purchase.tax || 0)}
                                                    </TableCell>
                                                    <TableCell className="text-right font-bold text-xs text-slate-900 font-mono">
                                                        {formatMoney(purchase.total)}
                                                    </TableCell>
                                                    <TableCell className="text-center">
                                                        <div className="flex justify-center items-center gap-1">
                                                            <Button
                                                                variant="outline"
                                                                size="sm"
                                                                title="Auditar y Editar Datos Fiscales / Ítems"
                                                                className="h-7 text-[11px] font-bold text-indigo-700 border-indigo-200 hover:bg-indigo-50 rounded-lg px-2"
                                                                onClick={() => openEditPurchaseModal(purchase)}
                                                            >
                                                                <Pencil className="h-3 w-3 mr-1 text-indigo-600" /> Auditar
                                                            </Button>
                                                            {purchase.evidenceUrls && purchase.evidenceUrls.length > 0 && (
                                                                <>
                                                                    <Button 
                                                                        variant="outline" 
                                                                        size="sm" 
                                                                        className="h-7 text-[11px] font-bold text-blue-700 border-blue-200 hover:bg-blue-50 rounded-lg px-2"
                                                                        onClick={() => setSelectedPurchaseForPrint(purchase)}
                                                                    >
                                                                        <Printer className="h-3 w-3 mr-1 text-blue-600" /> Limpiar
                                                                    </Button>
                                                                    <Button 
                                                                        variant="ghost" 
                                                                        size="sm" 
                                                                        className="h-7 w-7 p-0 text-slate-500 hover:text-slate-800 rounded-lg"
                                                                        onClick={() => setSelectedImage(purchase.evidenceUrls[0])}
                                                                    >
                                                                        <ImageIcon className="h-3.5 w-3.5" />
                                                                    </Button>
                                                                </>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })
                                    )}
                                </TableBody>
                            </Table>
                        </div>
                    </Card>
                )}
            </Tabs>

            {/* Modal: Escáner QR DGII */}
            <Dialog open={isQrScannerOpen} onOpenChange={setIsQrScannerOpen}>
                <DialogContent className="sm:max-w-md p-0 overflow-hidden border-0 bg-transparent shadow-none">
                    <DgiiQrScanner 
                        onScanSuccess={handleQrScanSuccess} 
                        onClose={() => setIsQrScannerOpen(false)} 
                    />
                </DialogContent>
            </Dialog>

            {/* Modal: Registrar Nuevo Gasto / Compra */}
            <Dialog open={isNewExpenseOpen} onOpenChange={setIsNewExpenseOpen}>
                <DialogContent className="sm:max-w-xl bg-white rounded-3xl p-6 max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle className="text-lg font-black text-slate-900 flex items-center gap-2">
                            <Plus className="w-5 h-5 text-emerald-600" /> Registrar Compra o Gasto Fiscal
                        </DialogTitle>
                        <DialogDescription className="text-xs text-slate-500">
                            Sube una foto de la factura para extraer automáticamente el tipo de comprobante, RNC, NCF, categoría de costo y desglose de ITBIS.
                        </DialogDescription>
                    </DialogHeader>

                    <form onSubmit={handleCreateExpense} className="space-y-3.5 pt-1">
                        {/* Bloque IA: Subir Foto de Factura */}
                        <div className="p-3 bg-indigo-50/70 border border-indigo-200 rounded-2xl space-y-2">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-indigo-950 flex items-center gap-1.5">
                                    <Sparkles className="w-4 h-4 text-indigo-600" /> Extracción Inteligente por Foto (IA)
                                </span>
                                {receiptPreview && (
                                    <button
                                        type="button"
                                        onClick={() => { setReceiptFile(null); setReceiptPreview(null); }}
                                        className="text-[11px] text-rose-600 hover:underline flex items-center gap-0.5 font-semibold"
                                    >
                                        <X className="w-3 h-3" /> Quitar foto
                                    </button>
                                )}
                            </div>
                            <div className="flex items-center gap-3">
                                <label className="flex-1 cursor-pointer flex items-center justify-center gap-2 border-2 border-dashed border-indigo-300 bg-white hover:bg-indigo-50/40 rounded-xl px-3 py-2.5 text-xs font-semibold text-indigo-700 transition-colors">
                                    {analyzingReceipt ? (
                                        <>
                                            <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                                            <span>Analizando comprobante y clasificando costos...</span>
                                        </>
                                    ) : (
                                        <>
                                            <Upload className="w-4 h-4 text-indigo-600" />
                                            <span>{receiptFile ? receiptFile.name : "Subir foto de Factura / Recibo / Voucher"}</span>
                                        </>
                                    )}
                                    <input
                                        type="file"
                                        accept="image/*"
                                        className="hidden"
                                        disabled={analyzingReceipt}
                                        onChange={(e) => {
                                            const f = e.target.files?.[0];
                                            if (f) {
                                                setReceiptFile(f);
                                                setReceiptPreview(URL.createObjectURL(f));
                                                handleAnalyzeReceiptPhoto(f);
                                            }
                                        }}
                                    />
                                </label>
                                {receiptPreview && (
                                    <img
                                        src={receiptPreview}
                                        alt="Preview"
                                        className="w-12 h-12 rounded-lg object-cover border border-indigo-200 shrink-0 cursor-pointer"
                                        onClick={() => setSelectedImage(receiptPreview)}
                                    />
                                )}
                            </div>
                        </div>

                        {/* Alertas de Auditoría Fiscal */}
                        {expenseForm.warnings.length > 0 && (
                            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl space-y-1">
                                <div className="text-[11px] font-bold text-amber-900 flex items-center gap-1">
                                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                    Observaciones Fiscales Detectadas:
                                </div>
                                <ul className="text-[11px] text-amber-800 list-disc pl-4 space-y-0.5">
                                    {expenseForm.warnings.map((w, idx) => (
                                        <li key={idx}>{w}</li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <Label className="text-xs font-bold">Tipo de Documento Fiscal</Label>
                                <select
                                    className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                    value={expenseForm.documentKind}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, documentKind: e.target.value as FiscalDocumentKind })}
                                >
                                    {Object.entries(FISCAL_DOCUMENT_LABELS).map(([code, label]) => (
                                        <option key={code} value={code}>{label}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <Label className="text-xs font-bold">Tipo de Egreso</Label>
                                <select 
                                    className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                    value={expenseForm.expenseType}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, expenseType: e.target.value as ExpenseType })}
                                >
                                    <option value="OPEX_TICKET">OPEX Ticket (Materiales)</option>
                                    <option value="OPEX_GENERAL">OPEX General (Almacén/Servicios)</option>
                                    <option value="CAPEX_EQUIPO">CAPEX (Equipos HVAC / Activos)</option>
                                    <option value="COMBUSTIBLE">Combustible & Flotilla</option>
                                </select>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <Label className="text-xs font-bold">Categoría de Costo</Label>
                                <select
                                    className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                    value={expenseForm.costCategory}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, costCategory: e.target.value as CostCategoryCode })}
                                >
                                    <option value="MATERIALES_DIRECTOS">Materiales Directos / Repuestos</option>
                                    <option value="FLOTILLA">Flotilla y Combustible</option>
                                    <option value="VIATICOS_CAMPO">Viáticos / Alimentación / Peajes</option>
                                    <option value="CAPEX_ACTIVOS">CAPEX (Equipos / Herramientas)</option>
                                    <option value="GASTOS_FIJOS">Gastos Fijos / Servicios</option>
                                    <option value="NOMINA">Nómina / Mano de Obra</option>
                                    <option value="OTROS">Otros Gastos</option>
                                </select>
                            </div>
                            <div>
                                <Label className="text-xs font-bold">Categoría DGII 606</Label>
                                <select
                                    className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                    value={expenseForm.dgiiTaxType}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, dgiiTaxType: e.target.value as Dgii606TaxType })}
                                >
                                    {Object.entries(DGII_606_CATEGORIES).map(([code, label]) => (
                                        <option key={code} value={code}>{label}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div className="grid grid-cols-3 gap-3">
                            <div>
                                <Label className="text-xs font-bold">Fecha Comprobante</Label>
                                <Input
                                    type="date"
                                    className="h-9 text-xs"
                                    value={expenseForm.date}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, date: e.target.value })}
                                />
                            </div>
                            <div>
                                <Label className="text-xs font-bold">Forma de Pago</Label>
                                <select 
                                    className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                    value={expenseForm.paymentMethod}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, paymentMethod: e.target.value as any })}
                                >
                                    <option value="CARD">Tarjeta de Crédito / Débito</option>
                                    <option value="TRANSFER">Transferencia Bancaria</option>
                                    <option value="CASH">Efectivo / Caja Chica</option>
                                </select>
                            </div>
                            <div>
                                <Label className="text-xs font-bold">Ticket ID (Opcional)</Label>
                                <Input 
                                    className="h-9 text-xs font-mono" 
                                    placeholder="Ej: #12345"
                                    value={expenseForm.ticketNumber}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, ticketNumber: e.target.value })}
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-3 gap-3">
                            <div>
                                <Label className="text-xs font-bold">Proveedor / Comercio</Label>
                                <Input 
                                    className="h-9 text-xs" 
                                    placeholder="Ej: Ferretería Ochoa"
                                    value={expenseForm.providerName}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, providerName: e.target.value })}
                                    required
                                />
                            </div>
                            <div>
                                <Label className="text-xs font-bold">RNC Proveedor</Label>
                                <Input 
                                    className="h-9 text-xs font-mono" 
                                    placeholder="Ej: 101010101"
                                    value={expenseForm.rnc}
                                    onChange={(e) => setExpenseForm({ ...expenseForm, rnc: e.target.value })}
                                />
                            </div>
                            <div>
                                <Label className="text-xs font-bold">e-NCF / NCF</Label>
                                <Input 
                                    className="h-9 text-xs font-mono" 
                                    placeholder="Ej: E310000000001 o B01..."
                                    value={expenseForm.eNcf || expenseForm.ncf}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        if (val.toUpperCase().startsWith("E")) {
                                            setExpenseForm({ ...expenseForm, eNcf: val, ncf: "" });
                                        } else {
                                            setExpenseForm({ ...expenseForm, ncf: val, eNcf: "" });
                                        }
                                    }}
                                />
                            </div>
                        </div>

                        <div className="p-3 bg-slate-50 border rounded-2xl space-y-2">
                            <div className="font-bold text-xs text-slate-800">Desglose Monetario (RD$)</div>
                            <div className="grid grid-cols-4 gap-2">
                                <div>
                                    <Label className="text-[11px]">Subtotal</Label>
                                    <Input 
                                        type="number"
                                        step="0.01"
                                        className="h-8 text-xs font-mono"
                                        value={expenseForm.subtotal}
                                        onChange={(e) => {
                                            const sub = Number(e.target.value);
                                            setExpenseForm({ ...expenseForm, subtotal: sub, total: Number((sub + expenseForm.tax + expenseForm.propinaLegal).toFixed(2)) });
                                        }}
                                    />
                                </div>
                                <div>
                                    <Label className="text-[11px]">ITBIS (18%)</Label>
                                    <Input 
                                        type="number"
                                        step="0.01"
                                        className="h-8 text-xs font-mono"
                                        value={expenseForm.tax}
                                        onChange={(e) => {
                                            const tx = Number(e.target.value);
                                            setExpenseForm({ ...expenseForm, tax: tx, total: Number((expenseForm.subtotal + tx + expenseForm.propinaLegal).toFixed(2)) });
                                        }}
                                    />
                                </div>
                                <div>
                                    <Label className="text-[11px]">10% Ley / Otros</Label>
                                    <Input 
                                        type="number"
                                        step="0.01"
                                        className="h-8 text-xs font-mono"
                                        value={expenseForm.propinaLegal}
                                        onChange={(e) => {
                                            const prop = Number(e.target.value);
                                            setExpenseForm({ ...expenseForm, propinaLegal: prop, total: Number((expenseForm.subtotal + expenseForm.tax + prop).toFixed(2)) });
                                        }}
                                    />
                                </div>
                                <div>
                                    <Label className="text-[11px] font-bold text-slate-900">Total</Label>
                                    <Input 
                                        type="number"
                                        step="0.01"
                                        className="h-8 text-xs font-mono font-bold"
                                        value={expenseForm.total}
                                        onChange={(e) => {
                                            const tot = Number(e.target.value);
                                            setExpenseForm({ ...expenseForm, total: tot, subtotal: Number(Math.max(0, tot - expenseForm.tax - expenseForm.propinaLegal).toFixed(2)) });
                                        }}
                                        required
                                    />
                                </div>
                            </div>
                        </div>

                        {expenseForm.expenseType === "CAPEX_EQUIPO" && (
                            <div className="p-3 bg-amber-50 border border-amber-200 rounded-2xl space-y-2 text-xs">
                                <div className="font-bold text-amber-900">Datos del Activo (CAPEX / Amortización):</div>
                                <div className="grid grid-cols-2 gap-2">
                                    <div>
                                        <Label className="text-[10px]">Modelo / Capacidad</Label>
                                        <Input 
                                            className="h-8 text-xs bg-white" 
                                            placeholder="Ej: Inverter 18k BTU"
                                            value={expenseForm.assetModel}
                                            onChange={(e) => setExpenseForm({ ...expenseForm, assetModel: e.target.value })}
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-[10px]">No. Serie</Label>
                                        <Input 
                                            className="h-8 text-xs bg-white font-mono" 
                                            placeholder="SN-123456"
                                            value={expenseForm.serialNumber}
                                            onChange={(e) => setExpenseForm({ ...expenseForm, serialNumber: e.target.value })}
                                        />
                                    </div>
                                </div>
                            </div>
                        )}

                        {expenseForm.expenseType === "COMBUSTIBLE" && (
                            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl space-y-2 text-xs">
                                <div className="font-bold text-rose-900">Auditoría de Combustible:</div>
                                <div className="grid grid-cols-3 gap-2">
                                    <div>
                                        <Label className="text-[10px]">Placa Vehículo</Label>
                                        <Input 
                                            className="h-8 text-xs bg-white uppercase font-mono" 
                                            placeholder="L-123456"
                                            value={expenseForm.vehiclePlate}
                                            onChange={(e) => setExpenseForm({ ...expenseForm, vehiclePlate: e.target.value })}
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-[10px]">Galones</Label>
                                        <Input 
                                            type="number"
                                            step="0.01"
                                            className="h-8 text-xs bg-white" 
                                            value={expenseForm.fuelGallons}
                                            onChange={(e) => setExpenseForm({ ...expenseForm, fuelGallons: Number(e.target.value) })}
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-[10px]">Kilometraje (Km)</Label>
                                        <Input 
                                            type="number"
                                            className="h-8 text-xs bg-white" 
                                            value={expenseForm.odometerKm}
                                            onChange={(e) => setExpenseForm({ ...expenseForm, odometerKm: Number(e.target.value) })}
                                        />
                                    </div>
                                </div>
                            </div>
                        )}

                        <div className="flex justify-end gap-2 pt-3 border-t">
                            <Button type="button" variant="ghost" onClick={() => setIsNewExpenseOpen(false)}>Cancelar</Button>
                            <Button type="submit" disabled={analyzingReceipt || savingExpense} className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs">
                                {savingExpense ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
                                Guardar Comprobante
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            {/* Mejora 5: Modal de Auditoría y Edición Fiscal Lado a Lado */}
            <Dialog open={!!editingPurchase} onOpenChange={(open) => !open && setEditingPurchase(null)}>
                <DialogContent className="sm:max-w-4xl bg-white rounded-3xl p-6 max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <div className="flex items-center justify-between pr-6">
                            <div>
                                <DialogTitle className="text-lg font-black text-slate-900 flex items-center gap-2">
                                    <ShieldCheck className="w-5 h-5 text-indigo-600" />
                                    Auditoría y Edición Fiscal de Comprobante
                                </DialogTitle>
                                <DialogDescription className="text-xs text-slate-500">
                                    Verifica la imagen original contra los datos extraídos, corrige el NCF/RNC o código 606 y aprueba el registro.
                                </DialogDescription>
                            </div>
                            {editingPurchase && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={savingAudit}
                                    onClick={() => handleDeletePurchase(editingPurchase.id)}
                                    className="text-rose-600 border-rose-200 hover:bg-rose-50 text-xs font-bold h-8"
                                >
                                    <Trash2 className="w-3.5 h-3.5 mr-1" /> Eliminar
                                </Button>
                            )}
                        </div>
                    </DialogHeader>

                    {editingPurchase && (
                        <form onSubmit={handleSaveEditedPurchase} className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2">
                            {/* Columna Izquierda: Foto Original + Estado 606 */}
                            <div className="lg:col-span-5 flex flex-col gap-3">
                                <div className="border rounded-2xl bg-slate-950 overflow-hidden flex items-center justify-center min-h-[280px] max-h-[420px] relative">
                                    {editingPurchase.evidenceUrls && editingPurchase.evidenceUrls.length > 0 ? (
                                        <img
                                            src={editingPurchase.evidenceUrls[0]}
                                            alt="Comprobante Fiscal"
                                            className="max-h-[400px] w-auto object-contain cursor-zoom-in"
                                            onClick={() => setSelectedImage(editingPurchase.evidenceUrls[0])}
                                        />
                                    ) : (
                                        <div className="text-slate-400 text-xs text-center p-6">
                                            <ImageIcon className="w-8 h-8 mx-auto mb-2 opacity-40" />
                                            Sin foto adjunta en este registro
                                        </div>
                                    )}
                                </div>

                                <div
                                    onClick={() => setEditForm(prev => ({ ...prev, verifiedFor606: !prev.verifiedFor606 }))}
                                    className={`cursor-pointer p-3 rounded-2xl border flex items-center justify-between transition-colors ${
                                        editForm.verifiedFor606
                                            ? "bg-emerald-50 border-emerald-300 text-emerald-950"
                                            : "bg-amber-50 border-amber-200 text-amber-950"
                                    }`}
                                >
                                    <div className="space-y-0.5">
                                        <div className="text-xs font-black flex items-center gap-1.5">
                                            <CheckCircle2 className={`w-4 h-4 ${editForm.verifiedFor606 ? "text-emerald-600" : "text-amber-600"}`} />
                                            {editForm.verifiedFor606 ? "Verificado para Formato 606 DGII" : "Pendiente de Revisión 606"}
                                        </div>
                                        <p className="text-[11px] opacity-80">
                                            Haz clic para cambiar el estado de validación contable.
                                        </p>
                                    </div>
                                    <Badge className={editForm.verifiedFor606 ? "bg-emerald-600 text-white" : "bg-amber-500 text-white"}>
                                        {editForm.verifiedFor606 ? "APROBADO" : "PENDIENTE"}
                                    </Badge>
                                </div>
                            </div>

                            {/* Columna Derecha: Formulario Editable Fiscal + Ítems */}
                            <div className="lg:col-span-7 space-y-3">
                                <div className="grid grid-cols-2 gap-2.5">
                                    <div>
                                        <Label className="text-xs font-bold">Tipo de Documento Fiscal</Label>
                                        <select
                                            className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                            value={editForm.documentKind}
                                            onChange={(e) => setEditForm({ ...editForm, documentKind: e.target.value as FiscalDocumentKind })}
                                        >
                                            {Object.entries(FISCAL_DOCUMENT_LABELS).map(([code, label]) => (
                                                <option key={code} value={code}>{label}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <Label className="text-xs font-bold">Tipo Contable</Label>
                                        <select
                                            className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                            value={editForm.expenseType}
                                            onChange={(e) => setEditForm({ ...editForm, expenseType: e.target.value as ExpenseType })}
                                        >
                                            <option value="OPEX_TICKET">OPEX Ticket (Materiales)</option>
                                            <option value="OPEX_GENERAL">OPEX General (Almacén/Servicios)</option>
                                            <option value="CAPEX_EQUIPO">CAPEX (Equipos / Herramientas)</option>
                                            <option value="COMBUSTIBLE">Combustible & Flotilla</option>
                                        </select>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-2.5">
                                    <div>
                                        <Label className="text-xs font-bold">Categoría de Costo</Label>
                                        <select
                                            className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                            value={editForm.costCategory}
                                            onChange={(e) => setEditForm({ ...editForm, costCategory: e.target.value as CostCategoryCode })}
                                        >
                                            <option value="MATERIALES_DIRECTOS">Materiales Directos / Repuestos</option>
                                            <option value="FLOTILLA">Flotilla y Combustible</option>
                                            <option value="VIATICOS_CAMPO">Viáticos / Alimentación / Peajes</option>
                                            <option value="CAPEX_ACTIVOS">CAPEX (Equipos / Herramientas)</option>
                                            <option value="GASTOS_FIJOS">Gastos Fijos / Servicios</option>
                                            <option value="NOMINA">Nómina / Mano de Obra</option>
                                            <option value="OTROS">Otros Gastos</option>
                                        </select>
                                    </div>
                                    <div>
                                        <Label className="text-xs font-bold">Código DGII 606</Label>
                                        <select
                                            className="w-full border rounded-xl p-2 text-xs bg-white h-9"
                                            value={editForm.dgiiTaxType}
                                            onChange={(e) => setEditForm({ ...editForm, dgiiTaxType: e.target.value as Dgii606TaxType })}
                                        >
                                            {Object.entries(DGII_606_CATEGORIES).map(([code, label]) => (
                                                <option key={code} value={code}>{label}</option>
                                            ))}
                                        </select>
                                    </div>
                                </div>

                                <div className="grid grid-cols-3 gap-2.5">
                                    <div>
                                        <Label className="text-xs font-bold">Proveedor / Emisor</Label>
                                        <Input
                                            className="h-8 text-xs"
                                            value={editForm.providerName}
                                            onChange={(e) => setEditForm({ ...editForm, providerName: e.target.value })}
                                            required
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-xs font-bold">RNC Emisor</Label>
                                        <Input
                                            className="h-8 text-xs font-mono"
                                            value={editForm.rnc}
                                            onChange={(e) => setEditForm({ ...editForm, rnc: e.target.value })}
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-xs font-bold">e-NCF / NCF</Label>
                                        <Input
                                            className="h-8 text-xs font-mono"
                                            value={editForm.eNcf || editForm.ncf}
                                            onChange={(e) => {
                                                const v = e.target.value.toUpperCase();
                                                if (v.startsWith("E")) setEditForm({ ...editForm, eNcf: v, ncf: "" });
                                                else setEditForm({ ...editForm, ncf: v, eNcf: "" });
                                            }}
                                        />
                                    </div>
                                </div>

                                <div className="grid grid-cols-3 gap-2.5">
                                    <div>
                                        <Label className="text-xs font-bold">Fecha Emisión</Label>
                                        <Input
                                            type="date"
                                            className="h-8 text-xs"
                                            value={editForm.date}
                                            onChange={(e) => setEditForm({ ...editForm, date: e.target.value })}
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-xs font-bold">Método de Pago</Label>
                                        <select
                                            className="w-full border rounded-xl p-1.5 text-xs bg-white h-8"
                                            value={editForm.paymentMethod}
                                            onChange={(e) => setEditForm({ ...editForm, paymentMethod: e.target.value as any })}
                                        >
                                            <option value="CARD">Tarjeta (03)</option>
                                            <option value="TRANSFER">Transferencia (02)</option>
                                            <option value="CASH">Efectivo (01)</option>
                                        </select>
                                    </div>
                                    <div>
                                        <Label className="text-xs font-bold">Cód. Seguridad e-CF</Label>
                                        <Input
                                            className="h-8 text-xs font-mono"
                                            value={editForm.securityCode}
                                            onChange={(e) => setEditForm({ ...editForm, securityCode: e.target.value })}
                                        />
                                    </div>
                                </div>

                                {/* Desglose Monetario */}
                                <div className="p-3 bg-slate-50 border rounded-2xl grid grid-cols-4 gap-2">
                                    <div>
                                        <Label className="text-[11px]">Subtotal</Label>
                                        <Input
                                            type="number"
                                            step="0.01"
                                            className="h-8 text-xs font-mono bg-white"
                                            value={editForm.subtotal}
                                            onChange={(e) => {
                                                const sub = Number(e.target.value);
                                                setEditForm({ ...editForm, subtotal: sub, total: Number((sub + editForm.tax + editForm.propinaLegal).toFixed(2)) });
                                            }}
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-[11px]">ITBIS</Label>
                                        <Input
                                            type="number"
                                            step="0.01"
                                            className="h-8 text-xs font-mono bg-white"
                                            value={editForm.tax}
                                            onChange={(e) => {
                                                const tx = Number(e.target.value);
                                                setEditForm({ ...editForm, tax: tx, total: Number((editForm.subtotal + tx + editForm.propinaLegal).toFixed(2)) });
                                            }}
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-[11px]">10% Ley</Label>
                                        <Input
                                            type="number"
                                            step="0.01"
                                            className="h-8 text-xs font-mono bg-white"
                                            value={editForm.propinaLegal}
                                            onChange={(e) => {
                                                const pr = Number(e.target.value);
                                                setEditForm({ ...editForm, propinaLegal: pr, total: Number((editForm.subtotal + editForm.tax + pr).toFixed(2)) });
                                            }}
                                        />
                                    </div>
                                    <div>
                                        <Label className="text-[11px] font-bold">Total RD$</Label>
                                        <Input
                                            type="number"
                                            step="0.01"
                                            className="h-8 text-xs font-mono font-bold bg-white"
                                            value={editForm.total}
                                            onChange={(e) => {
                                                const tot = Number(e.target.value);
                                                setEditForm({ ...editForm, total: tot, subtotal: Number(Math.max(0, tot - editForm.tax - editForm.propinaLegal).toFixed(2)) });
                                            }}
                                        />
                                    </div>
                                </div>

                                {/* Visor y Editor de Líneas de Detalle (Ítems) */}
                                <div className="space-y-1.5">
                                    <div className="flex items-center justify-between">
                                        <Label className="text-xs font-bold text-slate-700">Líneas de Detalle Extraídas ({editForm.items.length})</Label>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-6 text-[11px] text-indigo-600 px-2"
                                            onClick={() => setEditForm(prev => ({
                                                ...prev,
                                                items: [...prev.items, { description: "Artículo adicional", quantity: 1, unitPrice: 0, total: 0, isInventory: false }]
                                            }))}
                                        >
                                            + Añadir ítem
                                        </Button>
                                    </div>
                                    <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                                        {editForm.items.map((item, idx) => (
                                            <div key={idx} className="grid grid-cols-12 gap-1.5 items-center bg-slate-50 p-1.5 rounded-lg border text-xs">
                                                <Input
                                                    className="col-span-6 h-7 text-xs bg-white"
                                                    value={item.description}
                                                    onChange={(e) => {
                                                        const next = [...editForm.items];
                                                        next[idx] = { ...next[idx], description: e.target.value };
                                                        setEditForm({ ...editForm, items: next });
                                                    }}
                                                />
                                                <Input
                                                    type="number"
                                                    step="0.01"
                                                    className="col-span-2 h-7 text-xs font-mono bg-white text-center"
                                                    value={item.quantity}
                                                    onChange={(e) => {
                                                        const qty = Number(e.target.value);
                                                        const next = [...editForm.items];
                                                        next[idx] = { ...next[idx], quantity: qty, total: Number((qty * next[idx].unitPrice).toFixed(2)) };
                                                        setEditForm({ ...editForm, items: next });
                                                    }}
                                                />
                                                <Input
                                                    type="number"
                                                    step="0.01"
                                                    className="col-span-3 h-7 text-xs font-mono bg-white text-right"
                                                    value={item.unitPrice}
                                                    onChange={(e) => {
                                                        const up = Number(e.target.value);
                                                        const next = [...editForm.items];
                                                        next[idx] = { ...next[idx], unitPrice: up, total: Number((next[idx].quantity * up).toFixed(2)) };
                                                        setEditForm({ ...editForm, items: next });
                                                    }}
                                                />
                                                <button
                                                    type="button"
                                                    className="col-span-1 text-slate-400 hover:text-rose-600 flex justify-center"
                                                    onClick={() => setEditForm({ ...editForm, items: editForm.items.filter((_, i) => i !== idx) })}
                                                >
                                                    <X className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                <div className="flex justify-end gap-2 pt-3 border-t">
                                    <Button type="button" variant="ghost" onClick={() => setEditingPurchase(null)}>Cancelar</Button>
                                    <Button type="submit" disabled={savingAudit} className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs">
                                        {savingAudit ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <CheckCircle2 className="w-4 h-4 mr-1" />}
                                        Guardar Cambios Fiscales
                                    </Button>
                                </div>
                            </div>
                        </form>
                    )}
                </DialogContent>
            </Dialog>

            {/* Modal de Foto Original */}
            <Dialog open={!!selectedImage} onOpenChange={() => setSelectedImage(null)}>
                <DialogContent className="sm:max-w-3xl border-0 p-0 overflow-hidden bg-black/95">
                    <DialogHeader className="p-4 bg-gradient-to-b from-black/80 to-transparent absolute top-0 w-full z-10">
                        <DialogTitle className="text-white">Factura Original</DialogTitle>
                    </DialogHeader>
                    {selectedImage && (
                        <div className="w-full h-full min-h-[500px] flex items-center justify-center p-4 pt-16">
                            <img 
                                src={selectedImage} 
                                alt="Factura de la compra" 
                                className="max-w-full max-h-[80vh] object-contain rounded-md"
                            />
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            {/* Modal de Impresión con Fondo Blanco */}
            <ReceiptPrintModal
                open={!!selectedPurchaseForPrint}
                onOpenChange={(open) => !open && setSelectedPurchaseForPrint(null)}
                purchase={selectedPurchaseForPrint}
                ticketNumber={selectedPurchaseForPrint?.ticketNumber}
                clientName={selectedPurchaseForPrint?.clientName}
            />
        </div>
    );
}


export default function GastosPage() {
    return (
        <RoleGuard allowedRoles={["ADMIN", "GERENTE"]}>
            <GastosPageContent />
        </RoleGuard>
    );
}
