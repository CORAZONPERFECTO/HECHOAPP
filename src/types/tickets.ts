import { Timestamp } from "firebase/firestore";
import { EquipmentType } from "./assets";

export type ServiceType = 'MANTENIMIENTO' | 'INSTALACION' | 'REPARACION' | 'LEVANTAMIENTO' | 'ARRANQUE_EQUIPOS' | 'VERIFICACION' | 'CHEQUEO_GENERAL' | 'DESINSTALACION' | 'EMERGENCIA' | 'PREVENTIVO' | 'DIAGNOSTICO' | 'INSPECCION';
export type EventType = 'STATUS_CHANGE' | 'COMMENT' | 'PHOTO_UPLOAD' | 'CHECKLIST_UPDATE' | 'ASSIGNMENT' | 'TOOL_REPORT';
export type TicketStatus = 'OPEN' | 'IN_PROGRESS' | 'WAITING_CLIENT' | 'WAITING_PARTS' | 'COMPLETED' | 'CANCELLED';
export type TicketPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type ApprovalRequestType = 'MATERIAL_PURCHASE' | 'PRICE_CHANGE' | 'SCOPE_CHANGE' | 'OVERTIME' | 'OTHER';
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface DismantledPart {
    id: string;
    referenceNumber: string;
    referencePhotoUrl?: string;
    frontPhotoUrl?: string;
    backPhotoUrl?: string;
    wiringPhotos?: string[]; // Multiple photos of wiring
    platePhotoUrl?: string; // Model/Serial plate
    dismantledAt: Timestamp;
    dismantledBy: string; // technicianId
    dismantledByName: string;
}

export interface TicketEvent {
    id: string;
    ticketId: string;
    userId: string;
    userName?: string;
    type: EventType;
    description: string;
    timestamp: Timestamp;
    mediaUrl?: string;
    metadata?: any;
}

export interface TicketPhoto {
    url: string;
    type: 'BEFORE' | 'DURING' | 'AFTER' | 'SURVEY';
    description?: string;
    category?: string;
    tag?: string;
    timestamp?: { seconds: number; nanoseconds: number } | any;
    location?: string;
    area?: string;
    areaId?: string;
    equipmentId?: string; // Enlace al pasaporte inmutable del equipo
    size?: 'small' | 'medium' | 'large';
    details?: string;
}

export interface SurveyRequiredMaterial {
    description: string; // ej. "Filtro deshidratador soldable 3/8"
    quantity: number;
    unit: string; // ej. "Ud", "Lbs", "Pies"
}

export interface SurveyArea {
    id: string;
    name: string; // ej. "Habitación Master", "Sala / Comedor", "Techo / Condensadores"
    lengthMeters?: number;
    widthMeters?: number;
    heightMeters?: number;
    areaSquareMeters?: number; // Calculado: Largo × Ancho
    requiredBtu?: number; // Calculado: m2 * 650
    recommendedEquipment?: string; // ej. "Split Inverter 18,000 BTU 220V"
    voltage?: '110V' | '220V' | '208/230V 3Ph' | string;
    pipeDistanceMeters?: number;
    existingEquipment?: string; // Si hay equipo actual
    electricalStatus?: string; // ej. "Breaker 20A disponible"
    drainStatus?: string; // ej. "Drenaje por gravedad existente"
    notes?: string;
    // Recomendaciones específicas de esta área (redactadas por el técnico o por IA).
    // Alimentan la sección de recomendaciones del informe final en lugar de un texto genérico.
    recommendations?: string;
    // Materiales/repuestos requeridos detectados en el área (filtros, refrigerante, etc.).
    // Se consolidan al final del informe para servir de base a la cotización.
    requiredMaterials?: SurveyRequiredMaterial[];
    photos: TicketPhoto[];
    // Ficha Técnica del Equipo (Opcional - Placa & Tarjeta)
    brand?: string;
    model?: string;
    modelNumber?: string;
    serialNumber?: string;
    refrigerant?: string;
    refrigerantType?: string;
    platePhotoUrl?: string;
    boardPhotoUrl?: string;
    btuCapacity?: string;
    equipmentType?: string;
    technicianNotes?: string;
}

export type TicketSurveyArea = SurveyArea;

export interface SurveyBudget {
    equipmentItems: Array<{
        description: string;
        quantity: number;
        unitPrice: number;
        total: number;
    }>;
    materialItems: Array<{
        description: string;
        quantity: number;
        unitPrice: number;
        total: number;
    }>;
    laborCost: number;
    subtotal: number;
    tax: number;
    totalEstimated: number;
    notes?: string;
}

export interface TicketVideo {
    id: string;
    url: string;
    description?: string;
    uploadedAt: Timestamp | any;
    uploadedBy: string; // Nombre del técnico o persona que lo subió
}

export interface ChecklistItem {
    id: string;
    text: string;
    checked: boolean;
    assignedToId?: string;
    assignedToName?: string;
    assignedAt?: string;
}

export interface TicketVisit {
    id: string;
    visitNumber: number;
    technicianId: string;
    technicianName: string;
    status: 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETED';
    scheduledDate?: Timestamp;
    arrivedAt?: Timestamp;
    workStartedAt?: Timestamp;
    workEndedAt?: Timestamp;
    startMileage?: number;
    endMileage?: number;
    diagnosis?: string;
    solution?: string;
    recommendations?: string;
    photos?: TicketPhoto[];
}

export interface Ticket {
    id: string;
    number?: string;
    ticketNumber?: string;
    clientId?: string;
    clientName: string;
    ticketTypeId?: string;
    locationId?: string;
    locationName: string;
    locationUrl?: string;   // Google Maps / WhatsApp link set by manager or client
    locationArea?: string; // e.g., "CAP CANA"
    locationZone?: string; // e.g., "Bavaro"
    locationStreet?: string;
    locationHouseNumber?: string;
    specificLocation?: string; // e.g., "Villa 12"
    isRetainer?: boolean; // true si es Villa con Iguala (contrato de mantenimiento periódico)
    contractType?: 'IGUALA' | 'EVENTUAL';
    serviceType: string;
    priority: TicketPriority;
    description: string;
    status: TicketStatus;
    checklist: ChecklistItem[];
    materialsChecklist?: ChecklistItem[];
    photos: TicketPhoto[];
    surveyAreas?: SurveyArea[];
    surveyBudget?: SurveyBudget;
    videos?: TicketVideo[];
    dismantledParts?: DismantledPart[];
    technicianId?: string;
    technicianName?: string;
    tecnicoAsignadoId?: string;
    visits?: TicketVisit[];
    extraServices?: string[]; // Multiple additional services added by admin/manager
    creadoPorId?: string;
    diagnosis?: string;
    solution?: string;
    recommendations?: string;
    clientSignature?: string;
    clientSignatureName?: string; // Legible name of the person who signed
    allowGalleryUpload?: boolean;
    surveyGeneralNotes?: string;
    equipmentId?: string; // ID of the equipment being serviced
    equipmentIds?: string[]; // IDs de todos los equipos incluidos en el alcance del ticket (ej. mantenimiento de villa)
    interventionId?: string; // ID of the RIT Intervention created
    // SLA Fields
    slaResponseDeadline?: Timestamp; // When first response is due
    slaResolutionDeadline?: Timestamp; // When resolution is due
    firstResponseAt?: Timestamp; // When technician first responded
    resolvedAt?: Timestamp; // When ticket was completed

    // Date Planning
    scheduledStart?: Timestamp; // Programmed start
    scheduledEnd?: Timestamp; // Programmed end
    schedulingNote?: string; // Note from client if they couldn't pick a date
    closedAt?: Timestamp; // Actual closing time

    // Time Tracking (New)
    enRouteAt?: Timestamp; // When technician started moving towards location
    arrivedAt?: Timestamp; // When technician arrived at the location
    workStartedAt?: Timestamp; // When actual work started
    startMileage?: number;
    endMileage?: number;
    
    // Profitability Fields
    laborHours?: number; // Hours worked on this ticket
    laborRate?: number; // Hourly rate (RD$/hour)
    materialsCost?: number; // Cost of materials used
    otherCosts?: number; // Other expenses
    assignedMileageKm?: number; // KM distribuidos del día para este ticket
    vehicleMileageCost?: number; // Costo de desplazamiento/flotilla calculado para este ticket
    vehiclePlate?: string; // Placa del vehículo utilizado
    totalCost?: number; // Calculated: (laborHours * laborRate) + materialsCost + otherCosts + (vehicleMileageCost || 0)
    linkedInvoiceId?: string; // ID of related invoice
    revenue?: number; // Amount charged to client
    profitMargin?: number; // Calculated: ((revenue - totalCost) / revenue) * 100
    billingStatus?: 'PENDING' | 'BILLED' | 'PAID'; // Tracking billing state
    executionOrder?: number; // Manual override for technician's daily execution order

    // Standby / Pause Mode
    isStandby?: boolean;
    standbyReason?: string;
    standbyAt?: Timestamp | any;
    standbyBy?: string;

    // WhatsApp Ops / Subtickets / Draft Validation Metadata (Phase 4)
    isSubticket?: boolean;
    parentTicketId?: string;
    parentTicketNumber?: string;
    isDraft?: boolean;
    validationStatus?: 'PENDING_VALIDATION' | 'VALIDATED' | 'CORRECTION_REQUIRED';
    sourceChannel?: 'WEB' | 'WHATSAPP' | 'MOBILE';
    sourceDraftKey?: string;
    whatsappEquipmentRef?: string;
    whatsappMaterialsReported?: string[] | 'NINGUNO';
    whatsappTestsPerformed?: string;
    lastWhatsappReportAt?: Timestamp | any;

    createdAt: Timestamp;
    updatedAt: Timestamp;
}

export interface TicketType {
    id: string;
    name: string;
    key: string;
    description?: string;
    color: string;
    active: boolean;
    requiresPhotos: boolean;
    requiresSignature: boolean;
    requiresMaterials: boolean;
    defaultChecklist: ChecklistItem[];
    order?: number;
    createdAt: Timestamp;
    updatedAt: Timestamp;
}

export interface ApprovalRequest {
    id: string;
    ticketId?: string;
    assetId?: string; // Linked HVAC Asset
    ticketNumber?: string;
    requestedBy: string; // User ID
    requestedByName: string;
    type: ApprovalRequestType;
    title: string;
    description: string;
    amount?: number; // For purchases or price changes
    urgency: 'LOW' | 'MEDIUM' | 'HIGH';
    status: ApprovalStatus;
    reviewedBy?: string; // User ID
    reviewedByName?: string;
    reviewedAt?: Timestamp;
    reviewNotes?: string;
    createdAt: Timestamp;
    updatedAt: Timestamp;
}

export interface TicketToken {
    id: string;
    token: string; // The unique token string (can be same as ID)
    status: 'ACTIVE' | 'USED' | 'INVALID';
    ticketId?: string | null;
    createdAt: Timestamp;
    expiresAt?: Timestamp;
    createdBy: string; // User ID of admin who generated it
}

export interface TicketCrewToken {
    id: string;
    token: string;
    ticketId: string;
    ticketNumber?: string;
    clientName?: string;
    locationName?: string;
    maxOpens: number; // Default 2 (Principal + Ayudante)
    openCount: number;
    registeredDeviceIds: string[];
    status: 'ACTIVE' | 'CLOSED' | 'REVOKED';
    isStandby?: boolean;
    standbyReason?: string;
    standbyAt?: Timestamp | any;
    createdAt: Timestamp | any;
    updatedAt: Timestamp | any;
    expiresAt?: Timestamp | any;
    createdBy?: string;
    createdByName?: string;
}


