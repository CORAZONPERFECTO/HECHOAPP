"use client";

import { useState, useEffect, useRef } from "react";
import { Ticket, SurveyArea, TicketPhoto, SurveyBudget, SurveyRequiredMaterial } from "@/types/tickets";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { authFetch } from "@/lib/api-client";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { doc, setDoc, serverTimestamp } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { 
    Plus, 
    Trash2, 
    Camera, 
    Upload, 
    Calculator, 
    Zap, 
    Building2, 
    Ruler, 
    DollarSign, 
    Sparkles, 
    Image as ImageIcon,
    ChevronDown,
    ChevronUp,
    CheckCircle2,
    FileText,
    Layers,
    Maximize2,
    Loader2,
    Cpu,
    Barcode
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface TicketSurveyAreasProps {
    ticket: Ticket;
    onChange: (updatedTicket: Ticket) => void;
    onPhotoUpload?: (file: File) => Promise<string>;
}

const COMMON_AREA_SUGGESTIONS = [
    "Habitación Master",
    "Habitación 2",
    "Habitación 3",
    "Sala / Comedor",
    "Cocina",
    "Terraza / Balcón",
    "Techo / Condensadores",
    "Cuarto de Máquinas",
    "Tablero Eléctrico / Acometida"
];

function suggestBtuCapacity(areaM2: number): { btu: number; text: string } {
    if (!areaM2 || areaM2 <= 0) return { btu: 0, text: "Sin cálculo (ingrese medidas o elija BTU)" };
    const rawBtu = areaM2 * 650;
    if (rawBtu <= 12000) return { btu: 12000, text: "12,000 BTU (1 Ton)" };
    if (rawBtu <= 18000) return { btu: 18000, text: "18,000 BTU (1.5 Ton)" };
    if (rawBtu <= 24000) return { btu: 24000, text: "24,000 BTU (2 Ton)" };
    if (rawBtu <= 36000) return { btu: 36000, text: "36,000 BTU (3 Ton)" };
    if (rawBtu <= 48000) return { btu: 48000, text: "48,000 BTU (4 Ton)" };
    return { btu: 60000, text: "60,000 BTU (5 Ton o multizona)" };
}

export function TicketSurveyAreas({ ticket, onChange, onPhotoUpload }: TicketSurveyAreasProps) {
    const [localAreas, setLocalAreas] = useState<SurveyArea[]>(ticket.surveyAreas || []);
    const areasRef = useRef<SurveyArea[]>(localAreas);
    areasRef.current = localAreas;
    const areas = localAreas;

    const [expandedAreaId, setExpandedAreaId] = useState<string | null>(localAreas[0]?.id || null);
    const [previewPhoto, setPreviewPhoto] = useState<string | null>(null);
    const [isGeneratingSummary, setIsGeneratingSummary] = useState(false);

    const handleGenerateSummary = async () => {
        const areasData = ticket.surveyAreas?.map(a => 
            `Area: ${a.name}\nHallazgos: ${a.notes || "Ninguno"}\nRecomendaciones locales: ${(a as any).recommendations || "Ninguna"}`
        ).join("\n\n");

        if (!areasData || areasData.trim() === "") {
            alert("No hay hallazgos o notas en las áreas para resumir.");
            return;
        }

        setIsGeneratingSummary(true);
        try {
            const prompt = `Analiza estos hallazgos técnicos de diferentes áreas de un levantamiento de refrigeración/climatización:\n\n${areasData}\n\nRedacta un único resumen ejecutivo consolidado que describa el estado general del proyecto y liste las recomendaciones globales más importantes para el cliente. Sé profesional y técnico, pero claro.`;
            
            const response = await fetch("/api/gemini", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ prompt, task: "summarize" })
            });
            const data = await response.json();
            if (data.output) {
                onChange({ ...ticket, recommendations: data.output });
            } else {
                throw new Error("No output from AI");
            }
        } catch (error) {
            console.error(error);
            alert("Hubo un error al generar el resumen con IA.");
        } finally {
            setIsGeneratingSummary(false);
        }
    };
    const [newAreaName, setNewAreaName] = useState("");
    const [isBudgetOpen, setIsBudgetOpen] = useState(false);
    const [uploadingAreaId, setUploadingAreaId] = useState<string | null>(null);
    const [uploadProgress, setUploadProgress] = useState<string>("");
    const [uploadingSpecial, setUploadingSpecial] = useState<{ areaId: string; type: 'plate' | 'board' } | null>(null);
    const [generatingAI, setGeneratingAI] = useState<string | null>(null);

    // Sync from prop when not actively uploading photos
    useEffect(() => {
        if (!uploadingAreaId && !uploadingSpecial && ticket.surveyAreas) {
            setLocalAreas(ticket.surveyAreas);
        }
    }, [ticket.surveyAreas, uploadingAreaId, uploadingSpecial]);

    const updateAreas = async (newAreas: SurveyArea[]) => {
        // Immediate local state update to prevent UI flickers
        setLocalAreas(newAreas);
        areasRef.current = newAreas;

        // Consolidate survey photos from all areas
        const allSurveyPhotos: TicketPhoto[] = [];
        newAreas.forEach(a => {
            if (a.photos && a.photos.length > 0) {
                allSurveyPhotos.push(...a.photos);
            }
        });

        // Preserve non-survey photos (e.g. BEFORE/DURING/AFTER)
        const nonSurveyPhotos = (ticket.photos || []).filter(
            p => p.type !== 'SURVEY' && !allSurveyPhotos.some(sp => sp.url === p.url)
        );
        const mergedPhotos = [...allSurveyPhotos, ...nonSurveyPhotos];

        const updatedTicket: Ticket = {
            ...ticket,
            surveyAreas: newAreas,
            photos: mergedPhotos
        };

        onChange(updatedTicket);

        // Immediately persist to Firestore
        if (ticket.id) {
            try {
                await setDoc(doc(db, "tickets", ticket.id), {
                    surveyAreas: newAreas,
                    photos: mergedPhotos,
                    updatedAt: serverTimestamp()
                }, { merge: true });
            } catch (err) {
                console.warn("Auto-syncing survey areas to Firestore:", err);
            }
        }
    };

    const handleGenerateAreaSummaryWithAI = async (areaId: string) => {
        const area = areasRef.current.find(a => a.id === areaId);
        if (!area) return;

        const imageUrls = (area.photos || []).map(p => p.url).filter(Boolean);
        if (imageUrls.length === 0 && !area.notes && !area.recommendations) {
            alert('Agrega fotos o algunas notas antes de generar el resumen.');
            return;
        }

        setGeneratingAI(areaId);

        try {
            // Se envían las notas y recomendaciones del técnico como fuente principal,
            // para que la IA no las pierda al redactar.
            const technicianContext = [
                `Área: ${area.name}`,
                area.notes ? `Notas del técnico: ${area.notes}` : '',
                area.recommendations ? `Recomendaciones del técnico: ${area.recommendations}` : '',
            ].filter(Boolean).join('\n');

            const response = await authFetch('/api/gemini', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    task: 'summarize-area',
                    imageUrls,
                    context: technicianContext
                })
            });

            if (!response.ok) throw new Error('Error al generar resumen');
            const data = await response.json();
            const output = data.output;
            if (!output || typeof output !== 'object') throw new Error('Respuesta de IA inválida');

            const requiredMaterials: SurveyRequiredMaterial[] = Array.isArray(output.requiredMaterials)
                ? output.requiredMaterials
                    .filter((m: any) => m && typeof m.description === 'string' && m.description.trim())
                    .map((m: any) => ({
                        description: m.description.trim(),
                        quantity: Number(m.quantity) > 0 ? Number(m.quantity) : 1,
                        unit: typeof m.unit === 'string' && m.unit.trim() ? m.unit.trim() : 'Ud',
                    }))
                : [];
            const photoDescriptions: unknown[] = Array.isArray(output.photoDescriptions) ? output.photoDescriptions : [];

            const updated = areasRef.current.map(a => {
                if (a.id !== areaId) return a;
                const newPhotos = (a.photos || []).map((p, idx) =>
                    typeof photoDescriptions[idx] === 'string' && photoDescriptions[idx]
                        ? { ...p, description: photoDescriptions[idx] as string }
                        : p
                );
                return {
                    ...a,
                    notes: typeof output.notes === 'string' && output.notes.trim() ? output.notes : a.notes,
                    recommendations: typeof output.recommendations === 'string' && output.recommendations.trim()
                        ? output.recommendations
                        : a.recommendations,
                    requiredMaterials: requiredMaterials.length > 0 ? requiredMaterials : a.requiredMaterials,
                    photos: newPhotos,
                };
            });

            updateAreas(updated);
        } catch (e) {
            console.error(e);
            alert('Ocurrió un error al generar el resumen con IA.');
        } finally {
            setGeneratingAI(null);
        }
    };

    const handleAddArea = (nameToAdd?: string) => {
        const current = areasRef.current;
        const name = nameToAdd || newAreaName.trim() || `Área #${current.length + 1}`;
        const isTechnical = /techo|condensador|tablero|acometida|eléctrico|maquin/i.test(name);
        const newArea: SurveyArea = {
            id: `area-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            name,
            lengthMeters: 0,
            widthMeters: 0,
            areaSquareMeters: 0,
            requiredBtu: 0,
            recommendedEquipment: isTechnical ? "Soportes / Ubicación técnica" : "",
            voltage: "220V",
            pipeDistanceMeters: 0,
            notes: "",
            photos: []
        };

        const updated = [...current, newArea];
        updateAreas(updated);
        setExpandedAreaId(newArea.id);
        setNewAreaName("");
    };

    const handleDeleteArea = (id: string) => {
        const current = areasRef.current;
        const updated = current.filter(a => a.id !== id);
        updateAreas(updated);
        if (expandedAreaId === id) {
            setExpandedAreaId(updated[0]?.id || null);
        }
    };

    const handleAreaChange = (id: string, updates: Partial<SurveyArea>) => {
        const current = areasRef.current;
        const updated = current.map(a => {
            if (a.id !== id) return a;
            const merged = { ...a, ...updates };

            // Recalculate m2 and BTU if dimensions change
            if (updates.lengthMeters !== undefined || updates.widthMeters !== undefined) {
                const len = updates.lengthMeters !== undefined ? Number(updates.lengthMeters) : Number(a.lengthMeters || 0);
                const wid = updates.widthMeters !== undefined ? Number(updates.widthMeters) : Number(a.widthMeters || 0);
                const m2 = Math.round((len * wid) * 10) / 10;
                merged.areaSquareMeters = m2;
                if (m2 > 0) {
                    const rec = suggestBtuCapacity(m2);
                    if (rec.btu > 0 && (!a.requiredBtu || a.requiredBtu === 0)) {
                        merged.requiredBtu = rec.btu;
                        if (!a.recommendedEquipment) {
                            merged.recommendedEquipment = `Split Inverter ${rec.text} ${merged.voltage || '220V'}`;
                        }
                    }
                }
            }

            // If requiredBtu changed manually and recommendedEquipment is empty or standard default, update it
            if (updates.requiredBtu !== undefined) {
                const btu = updates.requiredBtu;
                if (btu > 0) {
                    if (!merged.recommendedEquipment || merged.recommendedEquipment.startsWith('Split Inverter')) {
                        merged.recommendedEquipment = `Split Inverter ${btu.toLocaleString()} BTU ${merged.voltage || '220V'}`;
                    }
                }
            }

            // If area name changed, update photo descriptions accordingly
            if (updates.name && merged.photos) {
                merged.photos = merged.photos.map(p => ({
                    ...p,
                    area: updates.name,
                    description: p.description && p.description.startsWith('Evidencia en ') ? `Evidencia en ${updates.name}` : p.description
                }));
            }

            return merged;
        });
        updateAreas(updated);
    };

    const handleAddPhotoToArea = async (areaId: string, e: React.ChangeEvent<HTMLInputElement>) => {
        const fileList = Array.from(e.target.files || []);
        if (fileList.length === 0) return;

        const currentAreas = areasRef.current;
        const area = currentAreas.find(a => a.id === areaId);
        if (!area) return;

        setUploadingAreaId(areaId);
        setUploadProgress(`Preparando ${fileList.length} ${fileList.length === 1 ? 'foto' : 'fotos'}...`);

        try {
            const { storage } = await import("@/lib/firebase");
            const { ref, uploadBytes, getDownloadURL } = await import("firebase/storage");
            const { compressImage } = await import("@/lib/image-utils");

            // Always read the latest version of the area
            const freshArea = areasRef.current.find(a => a.id === areaId) || area;
            const newPhotosList = [...(freshArea.photos || [])];
            const failedFiles: string[] = [];
            let uploadedCount = 0;

            const uploadWithRetry = async (storageRef: any, blob: Blob, metadata: any, maxRetries = 3) => {
                let lastError: any;
                for (let attempt = 1; attempt <= maxRetries; attempt++) {
                    try {
                        await uploadBytes(storageRef, blob, metadata);
                        return await getDownloadURL(storageRef);
                    } catch (err) {
                        lastError = err;
                        if (attempt < maxRetries) {
                            await new Promise(r => setTimeout(r, 800 * attempt));
                        }
                    }
                }
                throw lastError;
            };

            for (let i = 0; i < fileList.length; i++) {
                const file = fileList[i];
                setUploadProgress(`Subiendo ${i + 1}/${fileList.length}...`);

                try {
                    let url = "";

                    if (onPhotoUpload) {
                        try {
                            url = await onPhotoUpload(file);
                        } catch (err) {
                            console.warn("Custom onPhotoUpload failed, falling back to direct Storage upload:", err);
                        }
                    }

                    if (!url) {
                        // Compress to crisp 2K HD (max 2048px, quality 0.92) with safe fallback to raw file
                        let compressedBlob: Blob = file;
                        try {
                            compressedBlob = await compressImage(file, 2048, 0.92);
                        } catch (compErr) {
                            console.warn("Compression failed, uploading original file:", compErr);
                            compressedBlob = file;
                        }

                        const cleanName = (file.name || `photo_${i + 1}.jpg`).replace(/[^a-zA-Z0-9._-]/g, '_');
                        const filename = `tickets/${ticket.id || 'general'}/surveys/${Date.now()}_${i}_${cleanName}`;
                        const storageRef = ref(storage, filename);

                        url = await uploadWithRetry(storageRef, compressedBlob, {
                            contentType: compressedBlob.type || file.type || 'image/jpeg',
                            customMetadata: { 
                                ticketId: ticket.id || '', 
                                areaId: freshArea.id, 
                                areaName: freshArea.name 
                            }
                        });
                    }

                    if (!url || url.startsWith('blob:') || url.startsWith('data:')) {
                        throw new Error("No se pudo obtener una URL de almacenamiento permanente válida.");
                    }

                    newPhotosList.push({
                        url,
                        type: "SURVEY",
                        area: freshArea.name,
                        areaId: freshArea.id,
                        description: `Evidencia en ${freshArea.name}`,
                        size: "medium"
                    });
                    uploadedCount++;

                    // Update UI incrementally as each photo finishes
                    const incrementalAreas = areasRef.current.map(a =>
                        a.id === areaId ? { ...a, photos: [...newPhotosList] } : a
                    );
                    areasRef.current = incrementalAreas;
                    setLocalAreas(incrementalAreas);
                } catch (fileErr: any) {
                    console.error(`Error subiendo imagen ${file.name || i + 1}:`, fileErr);
                    failedFiles.push(file.name || `Foto ${i + 1}`);
                }
            }

            if (uploadedCount > 0) {
                const updated = areasRef.current.map(a => {
                    if (a.id !== areaId) return a;
                    return { ...a, photos: newPhotosList };
                });
                await updateAreas(updated);
            }

            if (failedFiles.length > 0) {
                alert(
                    uploadedCount > 0
                        ? `Se subieron ${uploadedCount} de ${fileList.length} fotos. No se pudieron subir: ${failedFiles.join(', ')}.`
                        : `Error al subir las imágenes (${failedFiles.join(', ')}). Por favor intenta de nuevo.`
                );
            }
        } catch (err: any) {
            console.error("Error uploading survey photos to Firebase Storage:", err);
            const msg = err instanceof Error ? err.message : (typeof err === 'string' ? err : 'Intenta nuevamente.');
            alert(`Error al subir las imágenes: ${msg}`);
        } finally {
            setUploadingAreaId(null);
            setUploadProgress("");
            e.target.value = "";
        }
    };

    const handleRemovePhotoFromArea = (areaId: string, photoIndex: number) => {
        const targetArea = areasRef.current.find(a => a.id === areaId);
        if (!targetArea) return;
        const photos = [...(targetArea.photos || [])];
        photos.splice(photoIndex, 1);
        handleAreaChange(areaId, { photos });
    };

    const handlePhotoDescriptionChange = (areaId: string, photoIndex: number, desc: string) => {
        const targetArea = areasRef.current.find(a => a.id === areaId);
        if (!targetArea) return;
        const photos = [...(targetArea.photos || [])];
        photos[photoIndex] = { ...photos[photoIndex], description: desc };
        handleAreaChange(areaId, { photos });
    };

    const handleUploadSpecialPhoto = async (areaId: string, type: 'plate' | 'board', e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setUploadingSpecial({ areaId, type });
        try {
            const { storage } = await import("@/lib/firebase");
            const { ref, uploadBytes, getDownloadURL } = await import("firebase/storage");
            const { compressImage } = await import("@/lib/image-utils");

            // Compress crisp 2K HD (max 2048px, quality 0.92) with safe fallback
            let compressedBlob: Blob = file;
            try {
                compressedBlob = await compressImage(file, 2048, 0.92);
            } catch (compErr) {
                console.warn("Compression failed for special photo, using original file:", compErr);
                compressedBlob = file;
            }

            const cleanName = (file.name || 'photo.jpg').replace(/[^a-zA-Z0-9._-]/g, '_');
            const prefix = type === 'plate' ? 'placa' : 'tarjeta';
            const filename = `tickets/${ticket.id || 'general'}/surveys/${prefix}_${Date.now()}_${cleanName}`;
            const storageRef = ref(storage, filename);

            let url = "";
            let lastErr: any;
            for (let attempt = 1; attempt <= 3; attempt++) {
                try {
                    await uploadBytes(storageRef, compressedBlob, {
                        contentType: compressedBlob.type || file.type || 'image/jpeg',
                        customMetadata: {
                            ticketId: ticket.id || '',
                            areaId,
                            type: prefix
                        }
                    });
                    url = await getDownloadURL(storageRef);
                    break;
                } catch (err) {
                    lastErr = err;
                    if (attempt < 3) await new Promise(r => setTimeout(r, 800 * attempt));
                }
            }
            if (!url && lastErr) throw lastErr;

            if (url) {
                handleAreaChange(areaId, type === 'plate' ? { platePhotoUrl: url } : { boardPhotoUrl: url });
            }
        } catch (err: any) {
            console.error(`Error uploading ${type} photo to Firebase Storage:`, err);
            const msg = err instanceof Error ? err.message : (typeof err === 'string' ? err : 'Intenta nuevamente.');
            alert(`Error al subir la imagen: ${msg}`);
        } finally {
            setUploadingSpecial(null);
            e.target.value = "";
        }
    };

    const handleRemoveSpecialPhoto = (areaId: string, type: 'plate' | 'board') => {
        handleAreaChange(areaId, type === 'plate' ? { platePhotoUrl: undefined } : { boardPhotoUrl: undefined });
    };

    // Resumen de Carga Térmica Total
    const totalM2 = areas.reduce((acc, a) => acc + (a.areaSquareMeters || 0), 0);
    const totalBtu = areas.reduce((acc, a) => acc + (a.requiredBtu || 0), 0);
    const totalPhotos = areas.reduce((acc, a) => acc + (a.photos?.length || 0), 0);

    return (
        <div className="space-y-6">
            {/* Header del Levantamiento */}
            <div className="p-4 md:p-6 bg-gradient-to-r from-blue-950 via-indigo-900 to-slate-900 text-white rounded-3xl shadow-xl space-y-3">
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                    <div>
                        <div className="flex items-center gap-2">
                            <span className="px-2.5 py-0.5 bg-blue-500/30 text-blue-300 text-[10px] font-black rounded-full uppercase tracking-wider border border-blue-400/30">
                                Modo Levantamiento & Inspección
                            </span>
                            <Badge variant="outline" className="text-emerald-400 border-emerald-400/40 text-[10px]">
                                {areas.length} {areas.length === 1 ? "Área" : "Áreas"}
                            </Badge>
                        </div>
                        <h2 className="text-xl md:text-2xl font-black tracking-tight mt-1">Levantamiento Técnico por Áreas</h2>
                        <p className="text-xs text-slate-300">
                            Registra medidas, cálculo de carga térmica (BTU), equipos sugeridos y fotos por ambiente.
                        </p>
                    </div>

                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            onClick={() => handleAddArea()}
                            className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold gap-1.5 rounded-2xl h-10 shadow-lg"
                        >
                            <Plus className="w-4 h-4" /> Agregar Ambiente
                        </Button>
                    </div>
                </div>

                {/* KPI Bar de Carga Térmica */}
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/10 text-center text-xs">
                    <div className="bg-white/10 p-2.5 rounded-2xl">
                        <span className="text-[10px] text-slate-300 block">Área Total Medida</span>
                        <span className="text-sm md:text-base font-black text-white">{totalM2.toFixed(1)} m²</span>
                    </div>
                    <div className="bg-white/10 p-2.5 rounded-2xl">
                        <span className="text-[10px] text-slate-300 block">Carga Térmica Total</span>
                        <span className="text-sm md:text-base font-black text-amber-300">{(totalBtu / 1000).toFixed(0)}k BTU ({ (totalBtu / 12000).toFixed(1) } TR)</span>
                    </div>
                    <div className="bg-white/10 p-2.5 rounded-2xl">
                        <span className="text-[10px] text-slate-300 block">Fotos de Evidencia</span>
                        <span className="text-sm md:text-base font-black text-emerald-300">{totalPhotos} fotos</span>
                    </div>
                </div>
            </div>

            {/* Chips de Sugerencias Rápidas */}
            <div className="space-y-1.5">
                <span className="text-xs font-bold text-slate-600 flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-blue-600" /> Sugerencias Rápidas de Ambientes:
                </span>
                <div className="flex flex-wrap gap-1.5">
                    {COMMON_AREA_SUGGESTIONS.map((sug) => {
                        const exists = areas.some(a => a.name.toLowerCase() === sug.toLowerCase());
                        return (
                            <button
                                key={sug}
                                type="button"
                                onClick={() => handleAddArea(sug)}
                                disabled={exists}
                                className={`px-3 py-1 rounded-xl text-xs font-medium transition-all ${
                                    exists 
                                    ? "bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed" 
                                    : "bg-white text-slate-700 border border-slate-300 hover:border-blue-500 hover:bg-blue-50 hover:text-blue-700 shadow-sm"
                                }`}
                            >
                                + {sug}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Lista de Áreas / Ambientes */}
            <div className="space-y-4">
                {areas.length === 0 ? (
                    <Card className="border-dashed border-2 border-slate-300 rounded-3xl p-8 text-center space-y-3">
                        <Building2 className="w-10 h-10 text-slate-400 mx-auto" />
                        <div className="space-y-1">
                            <h3 className="font-bold text-slate-800 text-sm">No has agregado áreas a este levantamiento</h3>
                            <p className="text-xs text-slate-500 max-w-md mx-auto">
                                Agrega las habitaciones, salas o áreas técnicas donde se instalarán o inspeccionarán equipos.
                            </p>
                        </div>
                        <Button 
                            type="button" 
                            onClick={() => handleAddArea("Sala / Comedor")} 
                            className="bg-blue-600 text-white text-xs font-bold rounded-2xl"
                        >
                            <Plus className="w-4 h-4 mr-1" /> Comenzar con Sala / Comedor
                        </Button>
                    </Card>
                ) : (
                    areas.map((area, idx) => {
                        const isExpanded = expandedAreaId === area.id;
                        const areaPhotos = area.photos || [];

                        return (
                            <Card key={area.id} className="rounded-3xl border-slate-200 shadow-sm overflow-hidden transition-all">
                                {/* Header del Área */}
                                <div 
                                    onClick={() => setExpandedAreaId(isExpanded ? null : area.id)}
                                    className={`p-4 flex items-center justify-between cursor-pointer transition-colors ${
                                        isExpanded ? "bg-slate-900 text-white" : "bg-slate-50 hover:bg-slate-100 text-slate-800"
                                    }`}
                                >
                                    <div className="flex items-center gap-3 flex-1 min-w-0 mr-2">
                                        <div className={`w-8 h-8 rounded-2xl flex-shrink-0 flex items-center justify-center font-black text-xs ${
                                            isExpanded ? "bg-blue-600 text-white" : "bg-slate-200 text-slate-700"
                                        }`}>
                                            {idx + 1}
                                        </div>
                                        <div className="flex-1 min-w-0" onClick={(e) => e.stopPropagation()}>
                                            <Input
                                                value={area.name}
                                                onChange={(e) => handleAreaChange(area.id, { name: e.target.value })}
                                                className={`h-8 text-xs font-black rounded-xl max-w-[220px] sm:max-w-xs transition-colors ${
                                                    isExpanded 
                                                    ? "bg-slate-800 text-white border-slate-700 focus:bg-slate-900" 
                                                    : "bg-white text-slate-900 border-slate-300"
                                                }`}
                                                placeholder="Nombre del Área / Ambiente"
                                            />
                                        </div>
                                        <span className={`text-[11px] font-mono hidden md:inline flex-shrink-0 ${isExpanded ? "text-slate-300" : "text-slate-500"}`}>
                                            {(area.areaSquareMeters && area.areaSquareMeters > 0) ? `${area.areaSquareMeters} m² • ` : ''}
                                            {area.requiredBtu && area.requiredBtu > 0 ? `${area.requiredBtu.toLocaleString()} BTU • ` : ''}
                                            {area.brand ? `${area.brand} • ` : ''}
                                            {areaPhotos.length} {areaPhotos.length === 1 ? 'foto' : 'fotos'}
                                            {(area.platePhotoUrl || area.boardPhotoUrl) ? ' • 🏷️ Ficha' : ''}
                                        </span>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleDeleteArea(area.id);
                                            }}
                                            className="h-8 w-8 p-0 text-rose-500 hover:bg-rose-500/20 hover:text-rose-400 rounded-xl"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </Button>
                                        <div className="p-1">
                                            {isExpanded ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
                                        </div>
                                    </div>
                                </div>

                                {/* Contenido Expandido del Área */}
                                {isExpanded && (
                                    <CardContent className="p-5 space-y-6 bg-white">
                                        {/* 1. Datos y Dimensiones */}
                                        <div className="space-y-3">
                                            <div className="flex items-center justify-between border-b pb-1.5">
                                                <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                                                    <Ruler className="w-4 h-4 text-blue-600" /> Dimensiones & Carga Térmica
                                                </span>
                                                <Badge className="bg-indigo-100 text-indigo-800 border-indigo-200 text-[10px]">
                                                    {suggestBtuCapacity(area.areaSquareMeters || 0).text}
                                                </Badge>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-1">
                                                <div>
                                                    <Label className="text-[11px] font-bold text-slate-700">Nombre del Ambiente / Área</Label>
                                                    <Input
                                                        className="h-9 text-xs font-bold bg-slate-50 border-slate-300"
                                                        placeholder="Ej: Habitación Master, Sala / Comedor..."
                                                        value={area.name}
                                                        onChange={(e) => handleAreaChange(area.id, { name: e.target.value })}
                                                    />
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold text-slate-700">Cálculo de Carga Térmica Sugerida</Label>
                                                    <div className="h-9 px-3 flex items-center bg-indigo-50 border border-indigo-200 rounded-xl text-xs font-bold text-indigo-900">
                                                        {suggestBtuCapacity(area.areaSquareMeters || 0).text}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                                <div>
                                                    <Label className="text-[11px] font-bold">Largo (m)</Label>
                                                    <Input
                                                        type="number"
                                                        step="0.1"
                                                        className="h-9 text-xs font-mono"
                                                        value={area.lengthMeters || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { lengthMeters: Number(e.target.value) })}
                                                    />
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold">Ancho (m)</Label>
                                                    <Input
                                                        type="number"
                                                        step="0.1"
                                                        className="h-9 text-xs font-mono"
                                                        value={area.widthMeters || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { widthMeters: Number(e.target.value) })}
                                                    />
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold">Área Calculada</Label>
                                                    <div className="h-9 px-3 flex items-center bg-slate-100 rounded-xl text-xs font-mono font-bold text-slate-800">
                                                        {area.areaSquareMeters && area.areaSquareMeters > 0 ? `${area.areaSquareMeters} m²` : "Sin medir"}
                                                    </div>
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold text-amber-900">Capacidad / BTU</Label>
                                                    <select
                                                        className="w-full h-9 border rounded-xl px-2 text-xs bg-amber-50/70 border-amber-300 font-mono font-bold text-amber-950 focus:bg-white transition-colors"
                                                        value={area.requiredBtu || 0}
                                                        onChange={(e) => {
                                                            const btuVal = Number(e.target.value);
                                                            handleAreaChange(area.id, {
                                                                requiredBtu: btuVal,
                                                                recommendedEquipment: btuVal > 0 
                                                                    ? `Split Inverter ${btuVal.toLocaleString()} BTU ${area.voltage || '220V'}`
                                                                    : (area.recommendedEquipment || "")
                                                            });
                                                        }}
                                                    >
                                                        <option value={0}>Sin definir / No aplica (Área técnica)</option>
                                                        <option value={9000}>9,000 BTU (0.75 Ton)</option>
                                                        <option value={12000}>12,000 BTU (1.0 Ton)</option>
                                                        <option value={18000}>18,000 BTU (1.5 Ton)</option>
                                                        <option value={24000}>24,000 BTU (2.0 Ton)</option>
                                                        <option value={36000}>36,000 BTU (3.0 Ton)</option>
                                                        <option value={48000}>48,000 BTU (4.0 Ton)</option>
                                                        <option value={60000}>60,000 BTU (5.0 Ton)</option>
                                                    </select>
                                                </div>
                                            </div>

                                            {/* Equipamiento Recomendado */}
                                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                                                <div>
                                                    <Label className="text-[11px] font-bold">Equipo Recomendado</Label>
                                                    <Input
                                                        className="h-9 text-xs"
                                                        placeholder="Ej: Split Inverter 18k BTU"
                                                        value={area.recommendedEquipment || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { recommendedEquipment: e.target.value })}
                                                    />
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold">Voltaje</Label>
                                                    <select
                                                        className="w-full h-9 border rounded-xl px-2 text-xs bg-white"
                                                        value={area.voltage || "220V"}
                                                        onChange={(e) => handleAreaChange(area.id, { voltage: e.target.value })}
                                                    >
                                                        <option value="220V">220V Monofásico</option>
                                                        <option value="110V">110V Monofásico</option>
                                                        <option value="208/230V 3Ph">208/230V Trifásico</option>
                                                    </select>
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold">Distancia Tubería (m)</Label>
                                                    <Input
                                                        type="number"
                                                        className="h-9 text-xs font-mono"
                                                        placeholder="Metros lineales"
                                                        value={area.pipeDistanceMeters || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { pipeDistanceMeters: Number(e.target.value) })}
                                                    />
                                                </div>
                                            </div>

                                            <div className="space-y-3 rounded-2xl border border-purple-200 bg-purple-50/40 p-3">
                                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                                    <span className="text-xs font-black text-purple-900">Diagnóstico del Área</span>
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="outline"
                                                        className="h-7 text-[11px] px-2 border-purple-300 bg-white text-purple-700 hover:bg-purple-100 font-bold gap-1"
                                                        onClick={() => handleGenerateAreaSummaryWithAI(area.id)}
                                                        disabled={generatingAI === area.id}
                                                    >
                                                        {generatingAI === area.id ? (
                                                            <Loader2 className="w-3 h-3 animate-spin" />
                                                        ) : (
                                                            <Sparkles className="w-3 h-3" />
                                                        )}
                                                        {generatingAI === area.id ? 'Analizando...' : 'Resumir Área con IA'}
                                                    </Button>
                                                </div>

                                                <div>
                                                    <Label className="text-[11px] font-bold">Hallazgos & Observaciones Técnicas</Label>
                                                    <Textarea
                                                        className="min-h-[80px] text-xs bg-white"
                                                        placeholder="Ej: Filtro deshidratador soldable obstruido, escarcha en línea de líquido..."
                                                        value={area.notes || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { notes: e.target.value })}
                                                    />
                                                </div>

                                                <div>
                                                    <Label className="text-[11px] font-bold">Recomendaciones del Área</Label>
                                                    <Textarea
                                                        className="min-h-[70px] text-xs bg-white"
                                                        placeholder="Ej: • Reemplazar filtro soldable 3/8 y realizar vacío y recarga"
                                                        value={area.recommendations || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { recommendations: e.target.value })}
                                                    />
                                                </div>

                                                <div className="space-y-1.5">
                                                    <div className="flex items-center justify-between">
                                                        <Label className="text-[11px] font-bold">Materiales Requeridos (para cotización)</Label>
                                                        <Button
                                                            type="button"
                                                            size="sm"
                                                            variant="ghost"
                                                            className="h-6 text-[11px] px-2 text-purple-700 gap-1"
                                                            onClick={() => handleAreaChange(area.id, {
                                                                requiredMaterials: [...(area.requiredMaterials || []), { description: '', quantity: 1, unit: 'Ud' }]
                                                            })}
                                                        >
                                                            <Plus className="w-3 h-3" /> Agregar
                                                        </Button>
                                                    </div>
                                                    {(area.requiredMaterials || []).length === 0 ? (
                                                        <p className="text-[11px] text-slate-500">Sin materiales. La IA los detecta de tus notas y fotos, o agrégalos manualmente.</p>
                                                    ) : (
                                                        (area.requiredMaterials || []).map((mat, mIdx) => {
                                                            const updateMat = (patch: Partial<SurveyRequiredMaterial>) => {
                                                                const list = [...(area.requiredMaterials || [])];
                                                                list[mIdx] = { ...list[mIdx], ...patch };
                                                                handleAreaChange(area.id, { requiredMaterials: list });
                                                            };
                                                            return (
                                                                <div key={mIdx} className="flex items-center gap-1.5">
                                                                    <Input
                                                                        type="number"
                                                                        min={0}
                                                                        className="h-8 w-16 text-xs font-mono bg-white"
                                                                        value={mat.quantity}
                                                                        onChange={(e) => updateMat({ quantity: Number(e.target.value) })}
                                                                    />
                                                                    <Input
                                                                        className="h-8 w-16 text-xs bg-white"
                                                                        value={mat.unit}
                                                                        onChange={(e) => updateMat({ unit: e.target.value })}
                                                                    />
                                                                    <Input
                                                                        className="h-8 flex-1 text-xs bg-white"
                                                                        placeholder="Descripción del material"
                                                                        value={mat.description}
                                                                        onChange={(e) => updateMat({ description: e.target.value })}
                                                                    />
                                                                    <Button
                                                                        type="button"
                                                                        size="icon"
                                                                        variant="ghost"
                                                                        className="h-8 w-8 text-rose-600"
                                                                        onClick={() => handleAreaChange(area.id, {
                                                                            requiredMaterials: (area.requiredMaterials || []).filter((_, i) => i !== mIdx)
                                                                        })}
                                                                    >
                                                                        <Trash2 className="w-3.5 h-3.5" />
                                                                    </Button>
                                                                </div>
                                                            );
                                                        })
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        {/* 2. Censo Técnico del Equipo / Condensador (Opcional - Placas & Tarjetas) */}
                                        <div className="space-y-3 pt-2 bg-slate-50/80 p-4 rounded-2xl border border-slate-200">
                                            <div className="flex items-center justify-between border-b border-slate-200/80 pb-2 flex-wrap gap-2">
                                                <div className="flex items-center gap-2">
                                                    <Cpu className="w-4 h-4 text-purple-600" />
                                                    <span className="text-xs font-black text-slate-800">
                                                        Ficha Técnica del Equipo / Condensador
                                                    </span>
                                                    <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200 text-[10px] font-bold">
                                                        Opcional
                                                    </Badge>
                                                </div>
                                                <span className="text-[11px] text-slate-500 hidden sm:inline">
                                                    Identificación preventiva de repuestos, compresores y tarjetas
                                                </span>
                                            </div>

                                            {/* Datos Técnicos de Placa */}
                                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                                                <div>
                                                    <Label className="text-[11px] font-bold text-slate-700">Marca</Label>
                                                    <Input
                                                        className="h-9 text-xs bg-white border-slate-300 font-semibold"
                                                        placeholder="Ej: Carrier, Daikin, Midea..."
                                                        value={area.brand || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { brand: e.target.value })}
                                                    />
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold text-slate-700">Modelo / N° de Parte</Label>
                                                    <Input
                                                        className="h-9 text-xs bg-white border-slate-300 font-mono font-medium"
                                                        placeholder="Ej: 38HDC024, MSAFB..."
                                                        value={area.modelNumber || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { modelNumber: e.target.value })}
                                                    />
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold text-slate-700">N° de Serie</Label>
                                                    <Input
                                                        className="h-9 text-xs bg-white border-slate-300 font-mono font-medium"
                                                        placeholder="Ej: SN-492810..."
                                                        value={area.serialNumber || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { serialNumber: e.target.value })}
                                                    />
                                                </div>
                                                <div>
                                                    <Label className="text-[11px] font-bold text-slate-700">Refrigerante</Label>
                                                    <select
                                                        className="w-full h-9 border border-slate-300 rounded-xl px-2 text-xs bg-white font-semibold text-slate-800"
                                                        value={area.refrigerant || ""}
                                                        onChange={(e) => handleAreaChange(area.id, { refrigerant: e.target.value })}
                                                    >
                                                        <option value="">Seleccionar gas...</option>
                                                        <option value="R410A">R410A (Ecológico)</option>
                                                        <option value="R32">R32 (Nueva generación)</option>
                                                        <option value="R22">R22 (Convencional)</option>
                                                        <option value="R404A">R404A (Media/Baja temp)</option>
                                                        <option value="R134a">R134a</option>
                                                        <option value="R407C">R407C</option>
                                                    </select>
                                                </div>
                                            </div>

                                            {/* Subida de Fotos Específicas: Placa Técnica y Tarjeta */}
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                                                {/* Slot 1: Foto Placa Técnica */}
                                                <div className="bg-white rounded-xl border border-dashed border-slate-300 p-3 flex flex-col justify-between">
                                                    <div className="flex items-center justify-between mb-2">
                                                        <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                                                            <Barcode className="w-4 h-4 text-blue-600" /> Foto Placa Técnica (Sticker)
                                                        </span>
                                                        {uploadingSpecial?.areaId === area.id && uploadingSpecial?.type === 'plate' && (
                                                            <span className="text-[10px] text-blue-600 font-bold flex items-center gap-1 animate-pulse">
                                                                <Loader2 className="w-3 h-3 animate-spin" /> Subiendo...
                                                            </span>
                                                        )}
                                                    </div>

                                                    {area.platePhotoUrl ? (
                                                        <div className="relative aspect-video rounded-lg overflow-hidden bg-slate-900 group">
                                                            <img
                                                                src={area.platePhotoUrl}
                                                                alt={`Placa técnica ${area.name}`}
                                                                className="w-full h-full object-cover cursor-pointer hover:scale-105 transition-transform"
                                                                onClick={() => setPreviewPhoto(area.platePhotoUrl!)}
                                                            />
                                                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                                                                <Button
                                                                    type="button"
                                                                    size="sm"
                                                                    variant="secondary"
                                                                    className="h-7 text-[11px] px-2 bg-white/90 hover:bg-white text-slate-800 font-semibold"
                                                                    onClick={() => setPreviewPhoto(area.platePhotoUrl!)}
                                                                >
                                                                    <Maximize2 className="w-3 h-3 mr-1" /> Ver Placa
                                                                </Button>
                                                                <Button
                                                                    type="button"
                                                                    size="sm"
                                                                    variant="destructive"
                                                                    className="h-7 text-[11px] px-2 bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                                                                    onClick={() => handleRemoveSpecialPhoto(area.id, 'plate')}
                                                                >
                                                                    <Trash2 className="w-3 h-3 mr-1" /> Quitar
                                                                </Button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-200 hover:border-blue-400 rounded-lg p-4 cursor-pointer bg-slate-50/60 hover:bg-blue-50/40 transition-colors">
                                                            <input
                                                                type="file"
                                                                accept="image/*"
                                                                className="hidden"
                                                                disabled={uploadingSpecial?.areaId === area.id}
                                                                onChange={(e) => handleUploadSpecialPhoto(area.id, 'plate', e)}
                                                            />
                                                            <Camera className="w-6 h-6 text-blue-500 mb-1" />
                                                            <span className="text-xs font-bold text-slate-700">Subir Placa Técnica</span>
                                                            <span className="text-[10px] text-slate-400 text-center">Sticker con modelo, voltaje y especificaciones</span>
                                                        </label>
                                                    )}
                                                </div>

                                                {/* Slot 2: Foto Tarjeta / Conexión Eléctrica */}
                                                <div className="bg-white rounded-xl border border-dashed border-slate-300 p-3 flex flex-col justify-between">
                                                    <div className="flex items-center justify-between mb-2">
                                                        <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                                                            <Cpu className="w-4 h-4 text-purple-600" /> Foto Tarjeta / Conexión
                                                        </span>
                                                        {uploadingSpecial?.areaId === area.id && uploadingSpecial?.type === 'board' && (
                                                            <span className="text-[10px] text-purple-600 font-bold flex items-center gap-1 animate-pulse">
                                                                <Loader2 className="w-3 h-3 animate-spin" /> Subiendo...
                                                            </span>
                                                        )}
                                                    </div>

                                                    {area.boardPhotoUrl ? (
                                                        <div className="relative aspect-video rounded-lg overflow-hidden bg-slate-900 group">
                                                            <img
                                                                src={area.boardPhotoUrl}
                                                                alt={`Tarjeta electrónica ${area.name}`}
                                                                className="w-full h-full object-cover cursor-pointer hover:scale-105 transition-transform"
                                                                onClick={() => setPreviewPhoto(area.boardPhotoUrl!)}
                                                            />
                                                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                                                                <Button
                                                                    type="button"
                                                                    size="sm"
                                                                    variant="secondary"
                                                                    className="h-7 text-[11px] px-2 bg-white/90 hover:bg-white text-slate-800 font-semibold"
                                                                    onClick={() => setPreviewPhoto(area.boardPhotoUrl!)}
                                                                >
                                                                    <Maximize2 className="w-3 h-3 mr-1" /> Ver Tarjeta
                                                                </Button>
                                                                <Button
                                                                    type="button"
                                                                    size="sm"
                                                                    variant="destructive"
                                                                    className="h-7 text-[11px] px-2 bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                                                                    onClick={() => handleRemoveSpecialPhoto(area.id, 'board')}
                                                                >
                                                                    <Trash2 className="w-3 h-3 mr-1" /> Quitar
                                                                </Button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-200 hover:border-purple-400 rounded-lg p-4 cursor-pointer bg-slate-50/60 hover:bg-purple-50/40 transition-colors">
                                                            <input
                                                                type="file"
                                                                accept="image/*"
                                                                className="hidden"
                                                                disabled={uploadingSpecial?.areaId === area.id}
                                                                onChange={(e) => handleUploadSpecialPhoto(area.id, 'board', e)}
                                                            />
                                                            <Zap className="w-6 h-6 text-purple-500 mb-1" />
                                                            <span className="text-xs font-bold text-slate-700">Subir Foto de Tarjeta</span>
                                                            <span className="text-[10px] text-slate-400 text-center">PCB Inverter, bornera o conexión condensador</span>
                                                        </label>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        {/* 3. Galería de Evidencias Fotográficas del Área */}
                                        <div className="space-y-3 pt-2">
                                            <div className="flex items-center justify-between border-b pb-1.5 flex-wrap gap-2">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                                                        <Camera className="w-4 h-4 text-emerald-600" /> Evidencias Fotográficas ({area.name})
                                                    </span>
                                                    {uploadingAreaId === area.id && (
                                                        <span className="text-[11px] text-blue-600 font-bold flex items-center gap-1 animate-pulse">
                                                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                            {uploadProgress}
                                                        </span>
                                                    )}
                                                </div>
                                                <label>
                                                    <input
                                                        type="file"
                                                        accept="image/*"
                                                        multiple
                                                        disabled={uploadingAreaId === area.id}
                                                        className="hidden"
                                                        onChange={(e) => handleAddPhotoToArea(area.id, e)}
                                                    />
                                                    <Button 
                                                        type="button" 
                                                        size="sm" 
                                                        disabled={uploadingAreaId === area.id}
                                                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl h-8 gap-1 disabled:opacity-50" 
                                                        asChild
                                                    >
                                                        <span>
                                                            {uploadingAreaId === area.id ? (
                                                                <>
                                                                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Subiendo...
                                                                </>
                                                            ) : (
                                                                <>
                                                                    <Upload className="w-3.5 h-3.5" /> Subir Fotos
                                                                </>
                                                            )}
                                                        </span>
                                                    </Button>
                                                </label>
                                            </div>

                                            {areaPhotos.length === 0 ? (
                                                <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl text-center text-xs text-slate-500">
                                                    No hay fotos en esta área. Sube fotos de la pared, techo, tablero o equipo actual.
                                                </div>
                                            ) : (
                                                /* Grid Proporcional de 2 o 3 Columnas */
                                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                                                    {areaPhotos.map((photo, pIdx) => (
                                                        <div key={pIdx} className="bg-slate-50 border border-slate-200 rounded-2xl overflow-hidden flex flex-col group shadow-sm">
                                                            <div className="relative aspect-video bg-black/5 overflow-hidden flex items-center justify-center">
                                                                <img
                                                                    src={photo.url}
                                                                    alt={photo.description || area.name}
                                                                    className="w-full h-full object-cover cursor-pointer hover:scale-105 transition-transform"
                                                                    onClick={() => setPreviewPhoto(photo.url)}
                                                                />
                                                                <Button
                                                                    type="button"
                                                                    size="icon"
                                                                    variant="destructive"
                                                                    onClick={() => handleRemovePhotoFromArea(area.id, pIdx)}
                                                                    className="absolute top-2 right-2 h-7 w-7 rounded-full shadow-md opacity-90 hover:opacity-100"
                                                                >
                                                                    <Trash2 className="w-3.5 h-3.5" />
                                                                </Button>
                                                            </div>
                                                            <div className="p-2 space-y-1">
                                                                <Input
                                                                    className="h-7 text-[11px] bg-white"
                                                                    placeholder="Pie de foto / Detalle..."
                                                                    value={photo.description || ""}
                                                                    onChange={(e) => handlePhotoDescriptionChange(area.id, pIdx, e.target.value)}
                                                                />
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </CardContent>
                                )}
                            </Card>
                        );
                    })
                )}
            </div>

            {/* Consolidado y Observaciones Generales */}
            <div className="mt-8">
                <Card className="rounded-3xl border-slate-200 shadow-sm overflow-hidden bg-slate-50">
                    <div className="p-4 bg-slate-800 text-white flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <FileText className="w-5 h-5 text-blue-400" />
                            <h3 className="font-bold text-sm">Resumen y Observaciones Generales</h3>
                        </div>
                        <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="bg-blue-600 hover:bg-blue-700 text-white border-0 h-8 text-xs font-bold gap-1.5"
                            onClick={handleGenerateSummary}
                            disabled={isGeneratingSummary}
                        >
                            {isGeneratingSummary ? (
                                <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Resumiendo...</>
                            ) : (
                                <><Sparkles className="w-3.5 h-3.5" /> Generar con IA</>
                            )}
                        </Button>
                    </div>
                    <CardContent className="p-4">
                        <p className="text-xs text-slate-500 mb-3">
                            Anota aquí el consolidado de hallazgos, diagnóstico global y observaciones que aplican a todo el levantamiento. Este resumen aparecerá al final del informe en lugar del texto genérico.
                        </p>
                        <Textarea
                            value={ticket.recommendations || ""}
                            onChange={(e) => onChange({ ...ticket, recommendations: e.target.value })}
                            placeholder="Escribe el resumen consolidado de las áreas aquí..."
                            className="min-h-[120px] text-sm bg-white border-slate-300 rounded-xl focus:border-blue-500 focus:ring-blue-500"
                        />
                    </CardContent>
                </Card>
            </div>

            {/* Modal para ver foto ampliada */}
            <Dialog open={!!previewPhoto} onOpenChange={() => setPreviewPhoto(null)}>
                <DialogContent className="sm:max-w-3xl p-0 bg-black/95 border-0 overflow-hidden">
                    <DialogHeader className="p-3 bg-black/60 text-white absolute top-0 w-full z-10">
                        <DialogTitle className="text-xs">Foto de Levantamiento</DialogTitle>
                    </DialogHeader>
                    {previewPhoto && (
                        <div className="p-4 pt-14 flex items-center justify-center min-h-[400px]">
                            <img src={previewPhoto} alt="Preview" className="max-w-full max-h-[80vh] object-contain rounded-lg" />
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </div>
    );
}
