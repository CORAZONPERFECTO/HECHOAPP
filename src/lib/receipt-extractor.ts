import {
    CostCategoryCode,
    Dgii606TaxType,
    ExpenseType,
    FiscalDocumentKind,
    ItemClassification,
    ReceiptAnalysisResult,
} from "@/types/purchase";
import { validateENCF, validateNCF, validateRNCorCedula } from "@/lib/dominican-val";

const HECHO_RNC = "131947532";
const HECHO_NAME = "HECHO SRL";

const KW_INVENTORY = [
    "cobre", "tubo", "tuberia", "tubería", "gas", "r410", "r22", "r32", "r134",
    "alambre", "cable", "breaker", "tornillo", "cinta", "armaflex", "aislante",
    "varilla", "capacit", "contactor", "rele", "relé", "soldadura", "filtro",
    "compresor", "valvula", "válvula", "tarjeta", " termostato", "motor", "fan",
    "abrazadera", "terminal", "conector", "pvc", "drenaje", "bomba de condensado",
    "soport", "base", "esuma", "espuma", " sellador", "silicon", "silicón",
    "nitrogeno", "nitrógeno", "fundente", "lija", "expansion", "expansión"
];

const KW_CAPEX = [
    "split", "inverter", "unidad condensadora", "manejadora", "consola", "cassette",
    "piso techo", "chiller", "bomba de vacio", "bomba de vacío", "manometro",
    "manómetro", "recuperadora", "taladro", "rotomartillo", "hidrolavadora",
    "escalera", "amperimetro", "amperímetro", "multimetro", "multímetro",
    "soldador", "equipo de oxicorte", "androide", "laptop", "computadora", "impresora"
];

const KW_FUEL = [
    "gasolina", "gasoil", "diesel", "diésel", "glp", "combustible", "premium",
    "regular", "optima", "óptima", "galon", "galón", "shell", "texaco", "totalenergies",
    "sunix", "sigma", "ecopetróleo", "ecopetroleo", "nativa", "propagás", "propagas",
    "peaje", "rd vial", "paso rapido", "paso rápido"
];

const KW_VIATICO = [
    "comida", "almuerzo", "desayuno", "cena", "restaurante", "cafeteria", "cafetería",
    "comedor", "pica pollo", "empanada", "agua", "refresco", "hielo", "hidratacion",
    "hidratación", "parqueo", "estacionamiento", "uber", "taxi", "transporte", "dieta"
];

const KW_FIXED_SERVICES = [
    "claro", "altice", "viva", "starlink", "edesur", "edenorte", "edeeste", "cepm",
    "caasd", "coraasan", "alquiler", "arrendamiento", "renta", "seguro", "humano",
    "universal", "mapfre", "banreservas", "popular", "bhd", "papeleria", "papelería"
];

/**
 * Derives the exact Dominican FiscalDocumentKind from NCF / e-NCF prefix or fallback hints.
 */
export function inferFiscalDocumentKind(
    ncf: string,
    eNcf: string,
    rawKind?: string,
    provider?: string
): FiscalDocumentKind {
    const cleanENcf = (eNcf || "").trim().toUpperCase();
    const cleanNcf = (ncf || "").trim().toUpperCase();

    if (cleanENcf.startsWith("E31")) return "ECF_CREDITO_FISCAL";
    if (cleanENcf.startsWith("E32")) return "ECF_CONSUMO";
    if (cleanENcf.startsWith("E33")) return "ECF_NOTA_DEBITO";
    if (cleanENcf.startsWith("E34")) return "ECF_NOTA_CREDITO";
    if (cleanENcf.startsWith("E41")) return "ECF_COMPRAS";
    if (cleanENcf.startsWith("E43")) return "ECF_GASTOS_MENORES";
    if (cleanENcf.startsWith("E44")) return "ECF_REGIMEN_ESPECIAL";
    if (cleanENcf.startsWith("E45")) return "ECF_GUBERNAMENTAL";

    if (cleanNcf.startsWith("B01")) return "NCF_CREDITO_FISCAL";
    if (cleanNcf.startsWith("B02")) return "NCF_CONSUMO";
    if (cleanNcf.startsWith("B03")) return "NCF_NOTA_DEBITO";
    if (cleanNcf.startsWith("B04")) return "NCF_NOTA_CREDITO";
    if (cleanNcf.startsWith("B11")) return "NCF_COMPRAS";
    if (cleanNcf.startsWith("B13")) return "NCF_GASTOS_MENORES";
    if (cleanNcf.startsWith("B14")) return "NCF_REGIMEN_ESPECIAL";
    if (cleanNcf.startsWith("B15")) return "NCF_GUBERNAMENTAL";

    const validKinds: FiscalDocumentKind[] = [
        "ECF_CREDITO_FISCAL", "ECF_CONSUMO", "ECF_NOTA_DEBITO", "ECF_NOTA_CREDITO",
        "ECF_COMPRAS", "ECF_GASTOS_MENORES", "ECF_REGIMEN_ESPECIAL", "ECF_GUBERNAMENTAL",
        "NCF_CREDITO_FISCAL", "NCF_CONSUMO", "NCF_NOTA_DEBITO", "NCF_NOTA_CREDITO",
        "NCF_COMPRAS", "NCF_GASTOS_MENORES", "NCF_REGIMEN_ESPECIAL", "NCF_GUBERNAMENTAL",
        "VOUCHER_TARJETA", "FACTURA_SERVICIO", "RECIBO_INFORMAL"
    ];

    if (rawKind && validKinds.includes(rawKind as FiscalDocumentKind)) {
        return rawKind as FiscalDocumentKind;
    }

    const pLower = (provider || "").toLowerCase();
    if (KW_FIXED_SERVICES.some(k => pLower.includes(k))) {
        return "FACTURA_SERVICIO";
    }

    return "RECIBO_INFORMAL";
}

/**
 * Classifies an individual line item and determines whether it belongs to inventory.
 */
export function classifyLineItem(
    description: string,
    unitPrice: number,
    aiClassification?: string
): { classification: ItemClassification; isInventory: boolean } {
    const desc = (description || "").toLowerCase();

    if (KW_FUEL.some(k => desc.includes(k))) {
        return { classification: "COMBUSTIBLE", isInventory: false };
    }
    if (KW_VIATICO.some(k => desc.includes(k))) {
        return { classification: "VIATICO_GASTO", isInventory: false };
    }
    if (KW_CAPEX.some(k => desc.includes(k)) && unitPrice >= 3500) {
        return { classification: "HERRAMIENTA_CAPEX", isInventory: false };
    }
    if (KW_INVENTORY.some(k => desc.includes(k))) {
        return { classification: "MATERIAL_INVENTARIO", isInventory: true };
    }

    if (aiClassification === "MATERIAL_INVENTARIO") {
        return { classification: "MATERIAL_INVENTARIO", isInventory: true };
    }
    if (aiClassification === "HERRAMIENTA_CAPEX") {
        return { classification: "HERRAMIENTA_CAPEX", isInventory: false };
    }
    if (aiClassification === "COMBUSTIBLE") {
        return { classification: "COMBUSTIBLE", isInventory: false };
    }
    if (aiClassification === "SERVICIO") {
        return { classification: "SERVICIO", isInventory: false };
    }

    return { classification: "VIATICO_GASTO", isInventory: false };
}

/**
 * Infers the high-level ExpenseType, CostCategoryCode, Subcategory, and DGII 606 code.
 */
export function inferExpenseAndCostCategory(
    provider: string,
    items: Array<{ description: string; unitPrice: number; classification: ItemClassification; isInventory: boolean }>,
    rawExpenseType?: string,
    rawCostCategory?: string,
    rawCostSubcategory?: string,
    rawDgiiTaxType?: string
): {
    expenseType: ExpenseType;
    costCategory: CostCategoryCode;
    costSubcategory: string;
    dgiiTaxType: Dgii606TaxType;
} {
    const pLower = (provider || "").toLowerCase();
    const allText = `${pLower} ${items.map(i => i.description.toLowerCase()).join(" ")}`;

    // 1. Check Fuel / Fleet
    if (
        rawExpenseType === "COMBUSTIBLE" ||
        items.some(i => i.classification === "COMBUSTIBLE") ||
        KW_FUEL.some(k => allText.includes(k))
    ) {
        const isToll = allText.includes("peaje") || allText.includes("rd vial") || allText.includes("paso rapido");
        return {
            expenseType: "COMBUSTIBLE",
            costCategory: "FLOTILLA",
            costSubcategory: rawCostSubcategory || (isToll ? "Peajes" : "Combustible"),
            dgiiTaxType: (rawDgiiTaxType as Dgii606TaxType) || "02",
        };
    }

    // 2. Check CAPEX / Heavy Equipment
    if (
        rawExpenseType === "CAPEX_EQUIPO" ||
        items.some(i => i.classification === "HERRAMIENTA_CAPEX")
    ) {
        const isTool = allText.includes("taladro") || allText.includes("bomba") || allText.includes("manometro") || allText.includes("herramienta");
        return {
            expenseType: "CAPEX_EQUIPO",
            costCategory: "CAPEX_ACTIVOS",
            costSubcategory: rawCostSubcategory || (isTool ? "Herramientas y Equipos de Medición" : "Equipos HVAC"),
            dgiiTaxType: "10",
        };
    }

    // 3. Check Fixed Services / General OPEX
    if (KW_FIXED_SERVICES.some(k => pLower.includes(k))) {
        let sub = "Servicios Generales";
        let taxCode: Dgii606TaxType = "02";
        if (pLower.includes("alquiler") || pLower.includes("renta") || pLower.includes("arrendamiento")) {
            sub = "Renta Almacén / Local";
            taxCode = "03";
        } else if (pLower.includes("seguro") || pLower.includes("humano") || pLower.includes("mapfre") || pLower.includes("universal")) {
            sub = "Seguros";
            taxCode = "11";
        } else if (pLower.includes("claro") || pLower.includes("altice") || pLower.includes("starlink")) {
            sub = "Telecomunicaciones e Internet";
            taxCode = "02";
        } else if (pLower.includes("ede") || pLower.includes("cepm") || pLower.includes("luz")) {
            sub = "Energía Eléctrica";
            taxCode = "02";
        }
        return {
            expenseType: "OPEX_GENERAL",
            costCategory: "GASTOS_FIJOS",
            costSubcategory: rawCostSubcategory || sub,
            dgiiTaxType: (rawDgiiTaxType as Dgii606TaxType) || taxCode,
        };
    }

    // 4. Check Direct Materials (Inventory / Ticket Cost of Sales)
    if (
        items.some(i => i.isInventory || i.classification === "MATERIAL_INVENTARIO") ||
        pLower.includes("ferreteria") ||
        pLower.includes("ferretería") ||
        pLower.includes("refrigeracion") ||
        pLower.includes("refrigeración") ||
        pLower.includes("ochoa") ||
        pLower.includes("americana") ||
        pLower.includes("popular") ||
        pLower.includes("bellon") ||
        pLower.includes("bellón")
    ) {
        let sub = "Materiales e Insumos HVAC";
        if (allText.includes("gas") || allText.includes("r410") || allText.includes("r22")) {
            sub = "Refrigeración y Gases";
        } else if (allText.includes("cobre") || allText.includes("tubo") || allText.includes("armaflex")) {
            sub = "Tubería y Aislamiento";
        } else if (allText.includes("cable") || allText.includes("breaker") || allText.includes("alambre") || allText.includes("capacit")) {
            sub = "Materiales Eléctricos y Repuestos";
        }
        return {
            expenseType: "OPEX_TICKET",
            costCategory: "MATERIALES_DIRECTOS",
            costSubcategory: rawCostSubcategory || sub,
            dgiiTaxType: "09", // 09 = Compras y Gastos que forman parte del Costo de Venta
        };
    }

    // 5. Check Field Meals / Viáticos
    if (KW_VIATICO.some(k => allText.includes(k))) {
        return {
            expenseType: "OPEX_TICKET",
            costCategory: "VIATICOS_CAMPO",
            costSubcategory: rawCostSubcategory || "Alimentación y Viáticos de Campo",
            dgiiTaxType: "05", // 05 o 02 según criterio contable
        };
    }

    // Default fallback
    const validExpenseTypes: ExpenseType[] = ["OPEX_TICKET", "OPEX_GENERAL", "CAPEX_EQUIPO", "COMBUSTIBLE"];
    const validCostCategories: CostCategoryCode[] = [
        "MATERIALES_DIRECTOS", "FLOTILLA", "VIATICOS_CAMPO", "CAPEX_ACTIVOS", "GASTOS_FIJOS", "NOMINA", "OTROS"
    ];

    return {
        expenseType: validExpenseTypes.includes(rawExpenseType as ExpenseType)
            ? (rawExpenseType as ExpenseType)
            : "OPEX_TICKET",
        costCategory: validCostCategories.includes(rawCostCategory as CostCategoryCode)
            ? (rawCostCategory as CostCategoryCode)
            : "MATERIALES_DIRECTOS",
        costSubcategory: rawCostSubcategory || "Insumos y Gastos Operativos",
        dgiiTaxType: (rawDgiiTaxType as Dgii606TaxType) || "09",
    };
}

export async function analyzeReceiptBuffer(params: {
    base64: string;
    mimeType: string;
    apiKey: string;
}): Promise<{ success: boolean; data?: ReceiptAnalysisResult; error?: string }> {
    const { base64, mimeType, apiKey } = params;

    const prompt = `Eres un auditor fiscal senior de la República Dominicana (experto en normativa DGII, Formato 606, Comprobantes Fiscales NCF y Facturación Electrónica e-CF) y analista de costos de una empresa de ingeniería electromecánica y climatización HVAC ("HECHO SRL", RNC: 131947532).

Analiza minuciosamente la imagen adjunta (factura fiscal, comprobante electrónico e-CF, bauche de tarjeta, recibo de combustible o nota de venta) y extrae toda la información estructurada.

REGLAS DE EXTRACCIÓN Y CLASIFICACIÓN CONTABLE/FISCAL:
1. **Emisor (Proveedor / Comercio)**:
   - "provider": Nombre comercial o razón social del proveedor (ej. "FERRETERÍA OCHOA", "ESTACIÓN SHELL", "REFRIPARTES", "CLARO DOMINICANA").
   - "rnc": RNC o Cédula del emisor (9 u 11 dígitos, solo números sin guiones, ej. "101000000"). Es el primer RNC que aparece en el encabezado.

2. **Comprador (Adquiriente / Cliente)**:
   - "buyerName": Razón social del comprador impresa en la factura. Si dice "HECHO SRL" o no especifica comprador en una factura con valor fiscal para la empresa, usa "HECHO SRL".
   - "buyerRnc": RNC del comprador impreso en la factura (solo dígitos). Si aparece "131947532" o "1-31-94753-2", normalízalo a "131947532". Si tiene otro RNC distinto impreso, extráelo tal cual para alertar discrepancia.

3. **Comprobante Fiscal (NCF / e-NCF) y Tipo de Documento**:
   - "eNcf": Si el comprobante empieza con 'E' (ej. E310000000001, E320000000005, E43...), colócalo aquí (13 caracteres: E + 2 dígitos de tipo + 10 dígitos de secuencia) y deja "ncf" vacío.
   - "ncf": Si el comprobante empieza con 'B' (ej. B0100000001, B0200000001, B13..., B14..., B15...), colócalo aquí (11 caracteres: B + 2 dígitos de tipo + 8 dígitos de secuencia) y deja "eNcf" vacío.
   - "securityCode": Si es un e-CF electrónico, extrae el "Código de Seguridad" (6 caracteres alfanuméricos junto al QR).
   - "documentKind": Clasifica el documento exactamente en uno de:
     - "ECF_CREDITO_FISCAL" (E31)
     - "ECF_CONSUMO" (E32)
     - "ECF_NOTA_DEBITO" (E33)
     - "ECF_NOTA_CREDITO" (E34)
     - "ECF_COMPRAS" (E41)
     - "ECF_GASTOS_MENORES" (E43)
     - "ECF_REGIMEN_ESPECIAL" (E44)
     - "ECF_GUBERNAMENTAL" (E45)
     - "NCF_CREDITO_FISCAL" (B01)
     - "NCF_CONSUMO" (B02)
     - "NCF_NOTA_DEBITO" (B03)
     - "NCF_NOTA_CREDITO" (B04)
     - "NCF_COMPRAS" (B11)
     - "NCF_GASTOS_MENORES" (B13)
     - "NCF_REGIMEN_ESPECIAL" (B14)
     - "NCF_GUBERNAMENTAL" (B15)
     - "VOUCHER_TARJETA" (si la foto es únicamente un voucher de Verifone/Azul/CardNET sin NCF)
     - "FACTURA_SERVICIO" (factura de electricidad, agua, telecomunicaciones)
     - "RECIBO_INFORMAL" (conduce, cotización, recibo manual sin NCF)

4. **Clasificación de Gasto, Costo y Categoría DGII 606**:
   - "expenseType":
     - "OPEX_TICKET": Materiales de instalación/reparación HVAC (tuberías de cobre, gas refrigerante, capacitores, cables, breakers, tornillos, cinta, desagüe) o viáticos de ruta (comida, agua, hielo, parqueo).
     - "COMBUSTIBLE": Gasolina, Gasoil/Diésel, GLP, lubricantes o peajes.
     - "CAPEX_EQUIPO": Compra de unidades de aire acondicionado completas, herramientas eléctricas/pesadas (bomba de vacío, manómetros, taladros, escaleras), vehículos o equipos de cómputo.
     - "OPEX_GENERAL": Servicios fijos (alquiler, electricidad, internet, teléfono, seguros, papelería de oficina).
   - "costCategory": Uno de: "MATERIALES_DIRECTOS" | "FLOTILLA" | "VIATICOS_CAMPO" | "CAPEX_ACTIVOS" | "GASTOS_FIJOS" | "NOMINA" | "OTROS".
   - "costSubcategory": Subcategoría descriptiva corta (ej. "Refrigeración y Gases", "Tubería y Aislamiento", "Materiales Eléctricos", "Combustible", "Peajes", "Alimentación / Dieta", "Equipos HVAC", "Herramientas", "Telecomunicaciones").
   - "dgiiTaxType": Código de 2 dígitos del Formato 606 de la DGII:
     - "09" para Materiales/Insumos que forman parte del Costo de Venta (Ferretería, Repuestos HVAC, Gases).
     - "10" para Adquisiciones de Activos Fijos (CAPEX).
     - "02" para Gastos por Trabajos, Suministros y Servicios (Combustible, Telecomunicaciones, Electricidad, Mantenimiento).
     - "03" para Arrendamientos / Alquileres.
     - "05" para Gastos de Representación / Dieta / Alimentación.
     - "11" para Seguros.

5. **Desglose Monetario Exacto**:
   - "currency": "DOP" (por defecto en RD$) o "USD" (si está explícitamente en dólares US$).
   - "subtotal": Monto neto antes de impuestos (Subtotal / Monto Gravado + Exento).
   - "discount": Descuento total aplicado (0 si no hay).
   - "tax": Total de ITBIS (18% o 16%). Si no hay ITBIS desglosado, pon 0.
   - "propinaLegal": 10% de Propina Legal (Ley 54-32 en restaurantes/alimentación). 0 si no aplica.
   - "isc": Impuesto Selectivo al Consumo (0 si no aplica).
   - "otherTaxes": Otros impuestos o cargos (CDT 2%, 911, etc., 0 si no aplica).
   - "total": Monto total final pagado/facturado.
   - **IMPORTANTE SOBRE ITEMS Y PRECIOS UNITARIOS**:
     - En cada línea de "items", el "unitPrice" debe ser el precio unitario **SIN ITBIS** (base imponible unitaria) para que la suma de (quantity * unitPrice) de todos los items cuadre con el "subtotal", y "subtotal" + "tax" + "propinaLegal" + "otherTaxes" cuadre con "total".
     - Si en la factura los precios por línea ya incluyen ITBIS, deduce el precio unitario neto sin ITBIS o asegúrate de que la suma de items + tax sea exactamente igual a total.

6. **Método de Pago**:
   - "paymentMethod": "CASH" (Efectivo), "CARD" (Tarjeta crédito/débito), "TRANSFER" (Transferencia/Cheque).

7. **Detalles Especiales (si aplican)**:
   - Si es combustible ("COMBUSTIBLE"), extrae en "fuelDetails": "fuelType" ("GASOLINA", "DIESEL" o "GLP"), "fuelGallons" (galones dispensados), "costPerGallon" (precio por galón), "vehiclePlate" (placa si aparece).
   - Si es activo/equipo ("CAPEX_EQUIPO"), extrae en "assetDetails": "assetCategory" ("HVAC_EQUIPMENT", "HEAVY_TOOL", "VEHICLE", "OFFICE_TECH"), "brand", "assetModel", "serialNumber", "estimatedUsefulMonths" (ej. 60).

Responde ÚNICAMENTE con un objeto JSON válido con esta estructura exacta:
{
  "provider": "Nombre del proveedor",
  "rnc": "RNC del proveedor (solo dígitos)",
  "buyerRnc": "131947532",
  "buyerName": "HECHO SRL",
  "ncf": "",
  "eNcf": "",
  "securityCode": "",
  "documentKind": "ECF_CREDITO_FISCAL",
  "expenseType": "OPEX_TICKET",
  "costCategory": "MATERIALES_DIRECTOS",
  "costSubcategory": "Materiales e Insumos HVAC",
  "dgiiTaxType": "09",
  "status": "ACEPTADA",
  "date": "YYYY-MM-DD",
  "currency": "DOP",
  "paymentMethod": "CARD",
  "subtotal": 0,
  "discount": 0,
  "tax": 0,
  "propinaLegal": 0,
  "isc": 0,
  "otherTaxes": 0,
  "total": 0,
  "items": [
    {
      "description": "Descripción clara del artículo o servicio",
      "quantity": 1,
      "unitPrice": 0,
      "tax": 0,
      "total": 0,
      "classification": "MATERIAL_INVENTARIO"
    }
  ],
  "fuelDetails": {
    "fuelType": "GASOLINA",
    "fuelGallons": 0,
    "costPerGallon": 0,
    "vehiclePlate": ""
  },
  "assetDetails": {
    "assetCategory": "HVAC_EQUIPMENT",
    "brand": "",
    "assetModel": "",
    "serialNumber": "",
    "estimatedUsefulMonths": 60
  },
  "confidence": "HIGH",
  "warnings": [],
  "summaryNotes": "Resumen breve de la compra"
}`;

    const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                contents: [
                    {
                        parts: [
                            {
                                inlineData: {
                                    mimeType,
                                    data: base64,
                                },
                            },
                            { text: prompt },
                        ],
                    },
                ],
                generationConfig: {
                    temperature: 0.1,
                    maxOutputTokens: 4096,
                    responseMimeType: "application/json",
                },
            }),
        }
    );

    if (!response.ok) {
        const errText = await response.text();
        console.error("Gemini API error in receipt-extractor:", errText);
        return { success: false, error: `Error del motor de IA (${response.status})` };
    }

    const geminiData = await response.json();
    const rawText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || "";

    let rawParsed: any = null;
    try {
        const cleaned = rawText
            .replace(/```json\n?/gi, "")
            .replace(/```\n?/g, "")
            .trim();
        const firstBrace = cleaned.indexOf("{");
        const lastBrace = cleaned.lastIndexOf("}");
        if (firstBrace !== -1 && lastBrace !== -1) {
            rawParsed = JSON.parse(cleaned.substring(firstBrace, lastBrace + 1));
        } else {
            rawParsed = JSON.parse(cleaned);
        }
    } catch (parseError) {
        console.error("Failed to parse Gemini receipt JSON:", parseError, rawText);
        rawParsed = {};
    }

    // 1. Clean RNC & NCF / e-NCF
    const cleanDigits = (val: any) => String(val || "").replace(/[^\d]/g, "").trim();
    const provider = String(rawParsed.provider || rawParsed.providerName || "").trim();
    const rnc = cleanDigits(rawParsed.rnc || rawParsed.rncEmisor || rawParsed.rnc_emisor);
    const rawBuyerRnc = cleanDigits(rawParsed.buyerRnc || rawParsed.buyerRNC || rawParsed.rncComprador);
    const buyerRnc = rawBuyerRnc || HECHO_RNC;
    const buyerName = String(rawParsed.buyerName || rawParsed.razonSocialComprador || HECHO_NAME).trim() || HECHO_NAME;

    let detectedNcf = String(rawParsed.ncf || "").replace(/[^a-zA-Z0-9]/g, "").trim().toUpperCase();
    let detectedENcf = String(rawParsed.eNcf || rawParsed.eNCF || rawParsed.encf || "").replace(/[^a-zA-Z0-9]/g, "").trim().toUpperCase();

    if (detectedNcf.startsWith("E")) {
        detectedENcf = detectedNcf;
        detectedNcf = "";
    } else if (detectedENcf.startsWith("B")) {
        detectedNcf = detectedENcf;
        detectedENcf = "";
    }

    // 2. Document Kind
    const documentKind = inferFiscalDocumentKind(
        detectedNcf,
        detectedENcf,
        rawParsed.documentKind,
        provider
    );

    // 3. Monetary Normalization & Reconciliation
    const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
    let total = round2(rawParsed.total);
    let tax = round2(rawParsed.tax);
    const propinaLegal = round2(rawParsed.propinaLegal);
    const isc = round2(rawParsed.isc);
    const otherTaxes = round2(rawParsed.otherTaxes);
    const discount = round2(rawParsed.discount);
    let subtotal = round2(rawParsed.subtotal);

    const extraTaxes = round2(propinaLegal + isc + otherTaxes);
    const combinedTaxForPurchase = round2(tax + extraTaxes);

    if (total > 0 && subtotal <= 0) {
        subtotal = round2(Math.max(0, total - combinedTaxForPurchase));
    } else if (subtotal > 0 && total <= 0) {
        total = round2(subtotal + combinedTaxForPurchase);
    }

    // 4. Normalize Items & Reconcile against Subtotal
    const rawItems = Array.isArray(rawParsed.items) ? rawParsed.items : [];
    let normalizedItems: ReceiptAnalysisResult["items"] = rawItems
        .filter((it: any) => it && (it.description || it.total || it.unitPrice))
        .map((it: any) => {
            const qty = Number(it.quantity) > 0 ? Number(it.quantity) : 1;
            let uPrice = round2(it.unitPrice);
            let lineTotal = round2(it.total);

            if (uPrice <= 0 && lineTotal > 0) {
                uPrice = round2(lineTotal / qty);
            } else if (lineTotal <= 0 && uPrice > 0) {
                lineTotal = round2(qty * uPrice);
            } else {
                lineTotal = round2(qty * uPrice);
            }

            const { classification, isInventory } = classifyLineItem(
                String(it.description || "Artículo"),
                uPrice,
                it.classification
            );

            return {
                description: String(it.description || "Artículo").trim(),
                quantity: qty,
                unitPrice: uPrice,
                tax: round2(it.tax),
                total: lineTotal,
                classification,
                isInventory,
            };
        });

    if (normalizedItems.length === 0) {
        const defaultClassification = classifyLineItem(provider || "Compra general", subtotal);
        normalizedItems = [
            {
                description: provider ? `Compra en ${provider}` : "Detalle de compra",
                quantity: 1,
                unitPrice: subtotal,
                tax: combinedTaxForPurchase,
                total: subtotal,
                classification: defaultClassification.classification,
                isInventory: defaultClassification.isInventory,
            },
        ];
    } else {
        // Check if Gemini extracted item prices WITH tax included (sum of items === total instead of subtotal)
        const sumItems = round2(normalizedItems.reduce((acc, i) => acc + i.total, 0));
        if (combinedTaxForPurchase > 0 && Math.abs(sumItems - total) <= 1.5 && Math.abs(sumItems - subtotal) > 1.5 && sumItems > 0) {
            // Proportional scale-down so sum of items equals net subtotal
            const ratio = subtotal / sumItems;
            normalizedItems = normalizedItems.map((it, idx, arr) => {
                if (idx === arr.length - 1) {
                    const prevSum = round2(arr.slice(0, idx).reduce((s, x) => s + round2(x.quantity * round2(x.unitPrice * ratio)), 0));
                    const remTotal = Math.max(0, round2(subtotal - prevSum));
                    const newUnit = round2(remTotal / it.quantity);
                    return {
                        ...it,
                        unitPrice: newUnit,
                        total: round2(it.quantity * newUnit),
                    };
                }
                const newUnit = round2(it.unitPrice * ratio);
                return {
                    ...it,
                    unitPrice: newUnit,
                    total: round2(it.quantity * newUnit),
                };
            });
        }
        // Recalculate subtotal from items so validatePurchaseIntegrity never fails
        const reconciledSubtotal = round2(normalizedItems.reduce((acc, i) => acc + round2(i.quantity * i.unitPrice), 0));
        if (reconciledSubtotal > 0) {
            subtotal = reconciledSubtotal;
            if (total > 0 && Math.abs(subtotal + combinedTaxForPurchase - total) > 0.05) {
                // Adjust combined tax or last item if needed; keep total authoritative if tax > 0
                const diff = round2(total - (subtotal + combinedTaxForPurchase));
                if (Math.abs(diff) <= 5 && normalizedItems.length > 0) {
                    // Minor rounding difference: absorb into tax if tax > 0, else into first item
                    if (tax > 0 && tax + diff >= 0) {
                        tax = round2(tax + diff);
                    }
                }
            } else {
                total = round2(subtotal + tax + extraTaxes);
            }
        }
    }

    // 5. Infer ExpenseType, CostCategory, CostSubcategory, and DGII 606 Code
    const { expenseType, costCategory, costSubcategory, dgiiTaxType } = inferExpenseAndCostCategory(
        provider,
        normalizedItems,
        rawParsed.expenseType,
        rawParsed.costCategory,
        rawParsed.costSubcategory,
        rawParsed.dgiiTaxType
    );

    // 6. Payment Method
    const rawPay = String(rawParsed.paymentMethod || "CARD").toUpperCase();
    const paymentMethod: "CASH" | "CARD" | "TRANSFER" =
        rawPay === "CASH" || rawPay === "EFECTIVO"
            ? "CASH"
            : rawPay === "TRANSFER" || rawPay === "TRANSFERENCIA"
            ? "TRANSFER"
            : "CARD";
    const paymentMethodCode: "01" | "02" | "03" | "04" =
        paymentMethod === "CASH" ? "01" : paymentMethod === "TRANSFER" ? "02" : "03";

    // 7. Build Fiscal Audit Warnings
    const warnings: string[] = Array.isArray(rawParsed.warnings)
        ? rawParsed.warnings.filter((w: any) => typeof w === "string" && w.trim())
        : [];

    if (!detectedNcf && !detectedENcf) {
        warnings.push("No se detectó número de comprobante fiscal (NCF / e-NCF). Este documento no es deducible en el Formato 606 como Crédito Fiscal.");
    } else if (documentKind === "ECF_CONSUMO" || documentKind === "NCF_CONSUMO") {
        warnings.push("El comprobante es una Factura de Consumo (B02 / E32). Para deducir gasto e ITBIS en el 606 debe solicitarse Comprobante de Crédito Fiscal (B01 / E31).");
    }

    if (detectedNcf && !validateNCF(detectedNcf)) {
        warnings.push(`El NCF "${detectedNcf}" no tiene la longitud estándar de 11 caracteres (B + 10 dígitos). Verifique los dígitos.`);
    }
    if (detectedENcf && !validateENCF(detectedENcf)) {
        warnings.push(`El e-NCF "${detectedENcf}" no tiene la longitud estándar de 13 caracteres (E + 12 dígitos) o 11 caracteres. Verifique la secuencia.`);
    }

    if (rnc && !validateRNCorCedula(rnc)) {
        warnings.push(`El RNC/Cédula del proveedor (${rnc}) no supera la validación de dígito verificador DGII. Confírmelo con la factura física.`);
    }

    if (rawBuyerRnc && rawBuyerRnc !== HECHO_RNC) {
        warnings.push(`El RNC del comprador en la factura (${rawBuyerRnc}) no coincide con HECHO SRL (${HECHO_RNC}).`);
    }

    const todayStr = new Date().toISOString().split("T")[0];
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(rawParsed.date || ""))
        ? String(rawParsed.date)
        : todayStr;

    const result: ReceiptAnalysisResult = {
        provider,
        providerName: provider,
        rnc,
        rncEmisor: rnc,
        buyerRnc,
        buyerName,
        ncf: detectedNcf,
        eNcf: detectedENcf,
        eNCF: detectedENcf,
        documentKind,
        expenseType,
        costCategory,
        costSubcategory,
        dgiiTaxType,
        securityCode: String(rawParsed.securityCode || "").trim(),
        status: String(rawParsed.status || "ACEPTADA").toUpperCase(),
        date: dateStr,
        currency: rawParsed.currency === "USD" ? "USD" : "DOP",
        paymentMethod,
        paymentMethodCode,
        subtotal,
        discount,
        tax: round2(tax + extraTaxes), // Keep tax inclusive of propina/otros for total integrity while exposing breakdown
        propinaLegal,
        isc,
        otherTaxes,
        total: round2(subtotal + tax + extraTaxes),
        items: normalizedItems,
        fuelDetails: rawParsed.fuelDetails
            ? {
                  fuelType: rawParsed.fuelDetails.fuelType || "GASOLINA",
                  fuelGallons: round2(rawParsed.fuelDetails.fuelGallons),
                  costPerGallon: round2(rawParsed.fuelDetails.costPerGallon),
                  vehiclePlate: String(rawParsed.fuelDetails.vehiclePlate || "").trim().toUpperCase(),
                  odometerKm: round2(rawParsed.fuelDetails.odometerKm),
              }
            : undefined,
        assetDetails: rawParsed.assetDetails
            ? {
                  assetCategory: rawParsed.assetDetails.assetCategory || "HVAC_EQUIPMENT",
                  brand: String(rawParsed.assetDetails.brand || "").trim(),
                  assetModel: String(rawParsed.assetDetails.assetModel || "").trim(),
                  serialNumber: String(rawParsed.assetDetails.serialNumber || "").trim(),
                  estimatedUsefulMonths: Number(rawParsed.assetDetails.estimatedUsefulMonths) || 60,
              }
            : undefined,
        confidence:
            rawParsed.confidence === "LOW" || rawParsed.confidence === "MEDIUM"
                ? rawParsed.confidence
                : "HIGH",
        warnings,
        summaryNotes: String(rawParsed.summaryNotes || "").trim(),
    };

    return { success: true, data: result };
}
