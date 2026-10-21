"use client";

import { useState, useEffect } from "react";
import { collection, query, orderBy, onSnapshot, addDoc, serverTimestamp } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { Expense, ExpenseCategory } from "@/types/finance";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Car, Users, Home, Loader2, DollarSign, Image as ImageIcon, Sparkles } from "lucide-react";
import { PhotoUploader } from "@/components/technician/photo-uploader";
import { analyzeReceiptAction } from "@/app/actions/analyze-receipt";
import { FISCAL_DOCUMENT_LABELS, FiscalDocumentKind } from "@/types/purchase";

export function CentroCostosTab() {
    const [expenses, setExpenses] = useState<Expense[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [analyzingPhoto, setAnalyzingPhoto] = useState(false);
    const { toast } = useToast();

    // Form
    const [category, setCategory] = useState<ExpenseCategory>("GASTOS_FIJOS");
    const [subcategory, setSubcategory] = useState("");
    const [amount, setAmount] = useState("");
    const [taxAmount, setTaxAmount] = useState("");
    const [providerName, setProviderName] = useState("");
    const [rnc, setRnc] = useState("");
    const [ncf, setNcf] = useState("");
    const [documentKind, setDocumentKind] = useState<string>("");
    const [description, setDescription] = useState("");
    const [receiptPhotos, setReceiptPhotos] = useState<string[]>([]);
    const [mileage, setMileage] = useState("");

    useEffect(() => {
        const q = query(collection(db, "expenses"), orderBy("date", "desc"));
        const unsub = onSnapshot(q, (snap) => {
            setExpenses(snap.docs.map(d => ({ id: d.id, ...d.data() } as Expense)));
            setLoading(false);
        });
        return () => unsub();
    }, []);

    const handleExtractFromUrl = async (photoUrl: string) => {
        if (!photoUrl) return;
        setAnalyzingPhoto(true);
        try {
            const response = await fetch(photoUrl);
            const blob = await response.blob();
            const file = new File([blob], "comprobante-opex.jpg", { type: blob.type || "image/jpeg" });
            const formData = new FormData();
            formData.append("file", file);

            const res = await analyzeReceiptAction(formData);
            if (!res.success || !res.data) {
                throw new Error(res.error || "No se pudo extraer información de la imagen.");
            }

            const data = res.data;
            const mappedCategory: ExpenseCategory =
                data.costCategory === "FLOTILLA" || data.expenseType === "COMBUSTIBLE"
                    ? "FLOTILLA"
                    : data.costCategory === "NOMINA"
                    ? "NOMINA"
                    : data.costCategory === "GASTOS_FIJOS"
                    ? "GASTOS_FIJOS"
                    : "OTROS";

            setCategory(mappedCategory);
            setSubcategory(data.costSubcategory || (mappedCategory === "FLOTILLA" ? "Combustible / Mantenimiento" : "Servicio Operativo"));
            if (data.total) setAmount(String(data.total));
            if (data.tax) setTaxAmount(String(data.tax));
            if (data.providerName) setProviderName(data.providerName);
            if (data.rnc) setRnc(data.rnc);
            if (data.eNcf || data.ncf) setNcf(data.eNcf || data.ncf || "");
            if (data.documentKind) setDocumentKind(data.documentKind);
            if (data.fuelDetails?.odometerKm) setMileage(String(data.fuelDetails.odometerKm));

            const itemsSummary = (data.items || [])
                .slice(0, 3)
                .map(i => i.description)
                .filter(Boolean)
                .join(", ");
            const autoDesc = [
                data.providerName,
                itemsSummary,
                data.eNcf || data.ncf ? `NCF: ${data.eNcf || data.ncf}` : null
            ].filter(Boolean).join(" — ");

            if (autoDesc) setDescription(autoDesc);

            toast({
                title: "Factura analizada con IA",
                description: `${data.providerName || "Comprobante"} • Total RD$ ${(data.total || 0).toLocaleString()} (${FISCAL_DOCUMENT_LABELS[data.documentKind] || data.documentKind})`
            });
        } catch (error: any) {
            console.error("Error extracting OPEX receipt:", error);
            toast({
                title: "No se pudo autocompletar",
                description: error?.message || "Puedes completar los campos manualmente.",
                variant: "destructive"
            });
        } finally {
            setAnalyzingPhoto(false);
        }
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!subcategory || !amount || !description) return;

        setSaving(true);
        try {
            await addDoc(collection(db, "expenses"), {
                category,
                subcategory,
                amount: parseFloat(amount),
                taxAmount: taxAmount ? parseFloat(taxAmount) : 0,
                providerName: providerName || null,
                rnc: rnc || null,
                ncf: ncf || null,
                documentKind: documentKind || null,
                description,
                receiptUrl: receiptPhotos[0] || null,
                mileage: mileage ? parseInt(mileage) : null,
                date: serverTimestamp(),
                createdBy: auth.currentUser?.uid || "Admin",
                createdAt: serverTimestamp()
            });

            toast({ title: "Gasto registrado", description: "Se ha añadido al Centro de Costos." });
            setSubcategory("");
            setAmount("");
            setTaxAmount("");
            setProviderName("");
            setRnc("");
            setNcf("");
            setDocumentKind("");
            setDescription("");
            setReceiptPhotos([]);
            setMileage("");
        } catch (error) {
            console.error(error);
            toast({ title: "Error", description: "No se pudo registrar el gasto.", variant: "destructive" });
        } finally {
            setSaving(false);
        }
    };

    const getCategoryIcon = (cat: string) => {
        switch (cat) {
            case 'FLOTILLA': return <Car className="h-4 w-4" />;
            case 'NOMINA': return <Users className="h-4 w-4" />;
            case 'GASTOS_FIJOS': return <Home className="h-4 w-4" />;
            default: return <DollarSign className="h-4 w-4" />;
        }
    };

    const formatMoney = (val: number) => {
        return new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' }).format(val);
    };

    return (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mt-4">
            {/* Form */}
            <div className="lg:col-span-1 space-y-4">
                <Card>
                    <CardHeader>
                        <CardTitle>Registrar OPEX / Nómina</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <form onSubmit={handleSave} className="space-y-4">
                            <div className="space-y-2 pb-3 border-b">
                                <div className="flex items-center justify-between">
                                    <Label className="text-xs font-bold text-indigo-950 flex items-center gap-1.5">
                                        <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                                        Comprobante / Factura (Autocompletado IA)
                                    </Label>
                                    {receiptPhotos[0] && (
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={analyzingPhoto}
                                            onClick={() => handleExtractFromUrl(receiptPhotos[0])}
                                            className="h-7 text-xs border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                                        >
                                            {analyzingPhoto ? (
                                                <><Loader2 className="h-3 w-3 animate-spin mr-1" /> Leyendo...</>
                                            ) : (
                                                <><Sparkles className="h-3 w-3 mr-1" /> Re-analizar con IA</>
                                            )}
                                        </Button>
                                    )}
                                </div>
                                <PhotoUploader 
                                    label="Subir Foto de Factura o Recibo"
                                    type="AFTER"
                                    photos={receiptPhotos.map((url, idx) => ({ id: String(idx + 1), url, type: 'AFTER', label: 'Comprobante', createdAt: new Date() as any }))}
                                    onChange={(photos) => {
                                        const newUrls = photos.map(p => p.url);
                                        const hadNone = receiptPhotos.length === 0;
                                        setReceiptPhotos(newUrls);
                                        if (hadNone && newUrls.length > 0) {
                                            handleExtractFromUrl(newUrls[0]);
                                        }
                                    }}
                                />
                                {analyzingPhoto && (
                                    <p className="text-xs text-indigo-600 flex items-center gap-1.5 font-medium">
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        Clasificando tipo de factura, categoría de costo y montos...
                                    </p>
                                )}
                            </div>

                            <div className="space-y-2">
                                <Label>Categoría Principal</Label>
                                <Select value={category} onValueChange={(v) => setCategory(v as ExpenseCategory)}>
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="FLOTILLA"><div className="flex items-center gap-2"><Car className="h-4 w-4 text-blue-600"/> Flotilla / Vehículos</div></SelectItem>
                                        <SelectItem value="NOMINA"><div className="flex items-center gap-2"><Users className="h-4 w-4 text-green-600"/> Nómina y Extras</div></SelectItem>
                                        <SelectItem value="GASTOS_FIJOS"><div className="flex items-center gap-2"><Home className="h-4 w-4 text-purple-600"/> Gastos Fijos (Local)</div></SelectItem>
                                        <SelectItem value="OTROS"><div className="flex items-center gap-2"><DollarSign className="h-4 w-4 text-gray-600"/> Otros</div></SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>

                            <div className="space-y-2">
                                <Label>Subcategoría (ej: Cambio de Aceite, Luz, Bono)</Label>
                                <Input value={subcategory} onChange={e => setSubcategory(e.target.value)} required />
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                                <div className="space-y-1">
                                    <Label className="text-xs">Proveedor (Opcional)</Label>
                                    <Input value={providerName} onChange={e => setProviderName(e.target.value)} placeholder="Ej: Edesur / Claro" className="h-8 text-xs" />
                                </div>
                                <div className="space-y-1">
                                    <Label className="text-xs">NCF / e-NCF (Opcional)</Label>
                                    <Input value={ncf} onChange={e => setNcf(e.target.value)} placeholder="B01... / E31..." className="h-8 text-xs font-mono" />
                                </div>
                            </div>

                            <div className="space-y-2">
                                <Label>Descripción o Detalle</Label>
                                <Input value={description} onChange={e => setDescription(e.target.value)} required />
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                                <div className="space-y-2">
                                    <Label>Monto Total (DOP)</Label>
                                    <Input type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} required />
                                </div>
                                <div className="space-y-2">
                                    <Label>ITBIS Incluido (DOP)</Label>
                                    <Input type="number" min="0" step="0.01" value={taxAmount} onChange={e => setTaxAmount(e.target.value)} placeholder="0.00" />
                                </div>
                            </div>

                            {category === 'FLOTILLA' && (
                                <div className="space-y-2">
                                    <Label>Kilometraje (Opcional)</Label>
                                    <Input type="number" min="0" value={mileage} onChange={e => setMileage(e.target.value)} placeholder="Ej: 45000" />
                                </div>
                            )}

                            <Button type="submit" className="w-full" disabled={saving || analyzingPhoto}>
                                {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Plus className="h-4 w-4 mr-2" />}
                                Guardar Gasto
                            </Button>
                        </form>
                    </CardContent>
                </Card>
            </div>

            {/* List */}
            <div className="lg:col-span-2">
                <Card>
                    <CardHeader>
                        <CardTitle>Historial OPEX y Nómina</CardTitle>
                    </CardHeader>
                    <CardContent>
                        {loading ? (
                            <div className="flex justify-center p-8"><Loader2 className="h-8 w-8 animate-spin text-blue-500" /></div>
                        ) : expenses.length === 0 ? (
                            <div className="text-center p-8 text-gray-500 border border-dashed rounded">No hay gastos operativos registrados.</div>
                        ) : (
                            <div className="space-y-3">
                                {expenses.map(exp => (
                                    <div key={exp.id} className="flex justify-between items-center bg-white p-4 border rounded-lg shadow-sm">
                                        <div className="flex items-center gap-4">
                                            <div className="p-3 bg-slate-100 rounded-full">
                                                {getCategoryIcon(exp.category)}
                                            </div>
                                            <div>
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <h4 className="font-semibold text-gray-900">{exp.subcategory}</h4>
                                                    {exp.ncf && (
                                                        <span className="text-[10px] font-mono bg-indigo-50 text-indigo-700 border border-indigo-200 px-1.5 py-0.5 rounded">
                                                            {exp.ncf}
                                                        </span>
                                                    )}
                                                    {exp.documentKind && (
                                                        <span className="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                                                            {FISCAL_DOCUMENT_LABELS[exp.documentKind as FiscalDocumentKind] || exp.documentKind}
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="text-sm text-gray-500">{exp.description}</p>
                                                <p className="text-xs text-gray-400 mt-1">
                                                    {exp.date?.toDate ? exp.date.toDate().toLocaleDateString() : 'Reciente'}
                                                    {exp.providerName && ` • ${exp.providerName}`}
                                                    {exp.rnc && ` (RNC: ${exp.rnc})`}
                                                    {exp.mileage && ` • Km: ${exp.mileage}`}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="text-right flex flex-col items-end gap-1">
                                            <span className="font-bold text-gray-900">{formatMoney(exp.amount)}</span>
                                            {exp.taxAmount ? (
                                                <span className="text-[11px] text-indigo-600 font-mono">
                                                    ITBIS: {formatMoney(exp.taxAmount)}
                                                </span>
                                            ) : null}
                                            {exp.receiptUrl && (
                                                <a href={exp.receiptUrl} target="_blank" className="text-xs text-blue-600 flex items-center hover:underline mt-0.5">
                                                    <ImageIcon className="h-3 w-3 mr-1" /> Ver Factura
                                                </a>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
