
import { Timestamp } from "firebase/firestore";

export type ExpenseType = 
    | 'OPEX_TICKET'     // Costo directo de materiales/insumos asignados a un ticket
    | 'OPEX_GENERAL'    // Gasto operativo recurrente (almacén, servicios, viáticos, etc.)
    | 'CAPEX_EQUIPO'    // Inversión en activos fijos (equipos HVAC mayores, herramientas pesadas)
    | 'COMBUSTIBLE';    // Combustible, peajes y lubricantes vinculados a flotilla

export type FiscalDocumentKind =
    | 'ECF_CREDITO_FISCAL'      // E31 - Factura de Crédito Fiscal Electrónica
    | 'ECF_CONSUMO'             // E32 - Factura de Consumo Electrónica
    | 'ECF_NOTA_DEBITO'         // E33 - Nota de Débito Electrónica
    | 'ECF_NOTA_CREDITO'        // E34 - Nota de Crédito Electrónica
    | 'ECF_COMPRAS'             // E41 - Comprobante Electrónico de Compras
    | 'ECF_GASTOS_MENORES'      // E43 - Comprobante Electrónico para Gastos Menores
    | 'ECF_REGIMEN_ESPECIAL'    // E44 - Regímenes Especiales Electrónico
    | 'ECF_GUBERNAMENTAL'       // E45 - Gubernamental Electrónico
    | 'NCF_CREDITO_FISCAL'      // B01 - Factura de Crédito Fiscal Tradicional
    | 'NCF_CONSUMO'             // B02 - Factura de Consumo Tradicional
    | 'NCF_NOTA_DEBITO'         // B03 - Nota de Débito Tradicional
    | 'NCF_NOTA_CREDITO'        // B04 - Nota de Crédito Tradicional
    | 'NCF_COMPRAS'             // B11 - Proveedores Informales / Compras
    | 'NCF_GASTOS_MENORES'      // B13 - Gastos Menores
    | 'NCF_REGIMEN_ESPECIAL'    // B14 - Regímenes Especiales
    | 'NCF_GUBERNAMENTAL'       // B15 - Gubernamental
    | 'VOUCHER_TARJETA'         // Bauche de terminal bancaria (Azul, CardNET, Visanet) sin NCF
    | 'FACTURA_SERVICIO'        // Factura de servicios (Luz, Agua, Telecomunicaciones)
    | 'RECIBO_INFORMAL';        // Recibo manual, conduce o cotización sin valor fiscal

export type Dgii606TaxType = '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09' | '10' | '11';

export type CostCategoryCode =
    | 'MATERIALES_DIRECTOS'     // Costo de Venta / Insumos HVAC de obra
    | 'FLOTILLA'                // Combustible, peajes, mantenimiento vehicular
    | 'VIATICOS_CAMPO'          // Dieta, alimentación, hidratación, parqueo en ruta
    | 'CAPEX_ACTIVOS'           // Equipos HVAC, herramientas eléctricas/medición, tecnología
    | 'GASTOS_FIJOS'            // Alquiler, electricidad, internet, teléfono, oficina
    | 'NOMINA'                  // Mano de obra subcontratada, extras
    | 'OTROS';

export type ItemClassification =
    | 'MATERIAL_INVENTARIO'
    | 'HERRAMIENTA_CAPEX'
    | 'COMBUSTIBLE'
    | 'VIATICO_GASTO'
    | 'SERVICIO';

export const DGII_606_CATEGORIES: Record<Dgii606TaxType, string> = {
    '01': '01 - Gastos de Personal',
    '02': '02 - Gastos por Trabajos, Suministros y Servicios',
    '03': '03 - Arrendamientos',
    '04': '04 - Gastos de Activos Fijos',
    '05': '05 - Gastos de Representación',
    '06': '06 - Otras Deducciones Admitidas',
    '07': '07 - Gastos Financieros',
    '08': '08 - Gastos Extraordinarios',
    '09': '09 - Compras y Gastos que forman parte del Costo de Venta',
    '10': '10 - Adquisiciones de Activos (CAPEX)',
    '11': '11 - Gastos de Seguros',
};

export const FISCAL_DOCUMENT_LABELS: Record<FiscalDocumentKind, string> = {
    ECF_CREDITO_FISCAL: 'e-CF Crédito Fiscal (E31)',
    ECF_CONSUMO: 'e-CF Consumo (E32)',
    ECF_NOTA_DEBITO: 'e-CF Nota de Débito (E33)',
    ECF_NOTA_CREDITO: 'e-CF Nota de Crédito (E34)',
    ECF_COMPRAS: 'e-CF Compras (E41)',
    ECF_GASTOS_MENORES: 'e-CF Gastos Menores (E43)',
    ECF_REGIMEN_ESPECIAL: 'e-CF Régimen Especial (E44)',
    ECF_GUBERNAMENTAL: 'e-CF Gubernamental (E45)',
    NCF_CREDITO_FISCAL: 'NCF Crédito Fiscal (B01)',
    NCF_CONSUMO: 'NCF Consumo (B02)',
    NCF_NOTA_DEBITO: 'NCF Nota de Débito (B03)',
    NCF_NOTA_CREDITO: 'NCF Nota de Crédito (B04)',
    NCF_COMPRAS: 'NCF Compras (B11)',
    NCF_GASTOS_MENORES: 'NCF Gastos Menores (B13)',
    NCF_REGIMEN_ESPECIAL: 'NCF Régimen Especial (B14)',
    NCF_GUBERNAMENTAL: 'NCF Gubernamental (B15)',
    VOUCHER_TARJETA: 'Bauche de Tarjeta (Sin NCF)',
    FACTURA_SERVICIO: 'Factura de Servicio',
    RECIBO_INFORMAL: 'Recibo / Conduce Informal',
};

export interface DgiiTaxData {
    rncEmisor?: string;
    rncComprador?: string;
    eNcf?: string;               // e-NCF electrónico (E31, E32, E34, E43...)
    ncf?: string;                // NCF tradicional (B01, B02...)
    documentKind?: FiscalDocumentKind;
    securityCode?: string;       // Código de seguridad del e-CF (6 caracteres)
    qrPayload?: string;          // Contenido crudo decodificado del QR
    taxType?: Dgii606TaxType;    // Tipo Bienes/Servicios Formato 606 (01 al 11)
    itbisWithheld?: number;      // ITBIS Retenido
    isrWithheld?: number;        // ISR Retenido
    propinaLegal?: number;       // 10% Propina Legal (Ley 54-32)
    isc?: number;                // Impuesto Selectivo al Consumo
    otherTaxes?: number;         // Otros impuestos / tasas (CDT, 911, etc.)
    discount?: number;           // Descuento comercial aplicado
    paymentMethodCode?: '01' | '02' | '03' | '04' | '05' | '06' | '07'; // Código DGII (01 Efectivo, 02 Cheque/Transf, 03 Tarjeta, 04 Crédito)
    isValidatedWithDgii?: boolean;
}

export interface AssetDetails {
    assetCategory: 'HVAC_EQUIPMENT' | 'HEAVY_TOOL' | 'VEHICLE' | 'OFFICE_TECH';
    serialNumber?: string;
    assetModel?: string;
    brand?: string;
    estimatedUsefulMonths?: number; // ej. 60 meses (5 años)
    monthlyDepreciation?: number;
    assignedLocationOrFleet?: string;
}

export interface VehicleExpenseDetails {
    vehiclePlate?: string;
    fleetId?: string;
    odometerKm?: number;
    fuelGallons?: number;
    fuelType?: 'GASOLINA' | 'DIESEL' | 'GLP';
    costPerGallon?: number;
}

export interface PurchaseItem {
    description: string;
    quantity: number;
    unitPrice: number;
    tax?: number;
    total: number;
    isInventory: boolean; // TRUE = Material, FALSE = Expense (Gas, Food, etc)
    classification?: ItemClassification;
    matchedProductId?: string; // If matched to existing product
}

export interface ReceiptAnalysisResult {
    provider: string;
    providerName: string;
    rnc: string;
    rncEmisor: string;
    buyerRnc: string;
    buyerName: string;
    ncf: string;
    eNcf: string;
    eNCF: string;
    documentKind: FiscalDocumentKind;
    expenseType: ExpenseType;
    costCategory: CostCategoryCode;
    costSubcategory: string;
    dgiiTaxType: Dgii606TaxType;
    securityCode: string;
    status: string;
    date: string;
    currency: 'DOP' | 'USD';
    paymentMethod: 'CASH' | 'CARD' | 'TRANSFER';
    paymentMethodCode: '01' | '02' | '03' | '04';
    subtotal: number;
    discount: number;
    tax: number;
    propinaLegal: number;
    isc: number;
    otherTaxes: number;
    total: number;
    items: Array<{
        description: string;
        quantity: number;
        unitPrice: number;
        tax?: number;
        total: number;
        classification: ItemClassification;
        isInventory: boolean;
    }>;
    fuelDetails?: {
        fuelType?: 'GASOLINA' | 'DIESEL' | 'GLP';
        fuelGallons?: number;
        costPerGallon?: number;
        vehiclePlate?: string;
        odometerKm?: number;
    };
    assetDetails?: {
        assetCategory?: 'HVAC_EQUIPMENT' | 'HEAVY_TOOL' | 'VEHICLE' | 'OFFICE_TECH';
        brand?: string;
        assetModel?: string;
        serialNumber?: string;
        estimatedUsefulMonths?: number;
    };
    confidence: 'HIGH' | 'MEDIUM' | 'LOW';
    warnings: string[];
    summaryNotes: string;
}

export interface Purchase {
    id: string;
    ticketId?: string;
    ticketNumber?: string;

    expenseType?: ExpenseType; // 'OPEX_TICKET' | 'OPEX_GENERAL' | 'CAPEX_EQUIPO' | 'COMBUSTIBLE'
    costCategory?: CostCategoryCode;
    costSubcategory?: string;
    documentKind?: FiscalDocumentKind;

    providerName: string;
    rnc?: string;
    ncf?: string; // Comprobante tradicional
    eNcf?: string; // Comprobante Electrónico (e-NCF)
    buyerRnc?: string; // RNC Comprador (HECHO SRL: 131947532)
    buyerName?: string; // Razón Social Comprador (HECHO SRL)
    status?: string; // Estado (e.g., ACEPTADA, PENDIENTE)

    date: Timestamp; // Firestore Timestamp

    currency?: 'DOP' | 'USD';
    subtotal: number;
    discount?: number;
    tax: number;
    propinaLegal?: number;
    isc?: number;
    otherTaxes?: number;
    total: number;

    items: PurchaseItem[];

    paymentMethod: 'CASH' | 'TRANSFER' | 'CARD';
    notes?: string;

    evidenceUrls: string[]; // Receipt photos

    dgiiData?: DgiiTaxData;
    assetDetails?: AssetDetails;
    vehicleDetails?: VehicleExpenseDetails;

    alegraSynced?: boolean;
    alegraBillId?: string;
    alegraSyncedAt?: Timestamp | Date;

    verifiedFor606?: boolean;
    qrVerified?: boolean;
    amortizationCostId?: string;

    createdByUserId: string;
    createdAt: Timestamp | Date;
}

