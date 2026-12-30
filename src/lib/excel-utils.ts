import { saveAs } from "file-saver";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { Invoice } from "@/types/finance";
import { Payment } from "@/types/finance";
import { Client } from "@/types/users";

const XLSX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export interface ExcelSheetInput {
    name: string;
    data: Record<string, unknown>[];
}

function sanitizeSheetName(name: string): string {
    const cleaned = name.replace(/[\\/*?:[\]]/g, " ").trim();
    return (cleaned || "Sheet1").slice(0, 31);
}

function normalizeCellValue(value: unknown): unknown {
    if (value === null || value === undefined) return "";
    if (value instanceof Date) return value;
    if (typeof value === "object") {
        const obj = value as Record<string, unknown>;
        if (Array.isArray(obj.richText)) {
            return obj.richText
                .map((part) => (typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
                .join("");
        }
        if ("result" in obj) {
            return normalizeCellValue(obj.result);
        }
        if ("text" in obj && typeof obj.text === "string") {
            return obj.text;
        }
        if ("error" in obj) {
            return "";
        }
    }
    return value;
}

export async function exportSheetsToExcel(sheets: ExcelSheetInput[], fileName: string): Promise<void> {
    const ExcelJSModule = await import("exceljs");
    const WorkbookCtor = ExcelJSModule.Workbook ?? ExcelJSModule.default?.Workbook;
    const workbook = new WorkbookCtor();

    for (const sheetInput of sheets) {
        const worksheet = workbook.addWorksheet(sanitizeSheetName(sheetInput.name));
        const rows = sheetInput.data;
        if (!rows || rows.length === 0) continue;

        const keys = Array.from(
            rows.reduce((set, row) => {
                Object.keys(row).forEach((k) => set.add(k));
                return set;
            }, new Set<string>())
        );

        worksheet.columns = keys.map((key) => {
            let maxLen = key.length;
            for (const row of rows) {
                const cellVal = row[key];
                const strLen = cellVal === null || cellVal === undefined ? 0 : String(cellVal).length;
                if (strLen > maxLen) maxLen = strLen;
            }
            return {
                header: key,
                key,
                width: Math.min(Math.max(maxLen + 3, 12), 50),
            };
        });

        worksheet.getRow(1).font = { bold: true };
        for (const row of rows) {
            worksheet.addRow(row);
        }
    }

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: XLSX_MIME_TYPE });
    const finalName = fileName.endsWith(".xlsx") ? fileName : `${fileName}.xlsx`;
    saveAs(blob, finalName);
}

export async function exportToExcel(
    data: Record<string, unknown>[],
    fileName: string,
    sheetName: string = "Sheet1"
): Promise<void> {
    await exportSheetsToExcel([{ name: sheetName, data }], fileName);
}

export async function readExcelFile<T extends Record<string, unknown> = Record<string, unknown>>(
    input: File | ArrayBuffer
): Promise<T[]> {
    const ExcelJSModule = await import("exceljs");
    const WorkbookCtor = ExcelJSModule.Workbook ?? ExcelJSModule.default?.Workbook;
    const workbook = new WorkbookCtor();

    const buffer = input instanceof ArrayBuffer ? input : await input.arrayBuffer();
    await workbook.xlsx.load(buffer);

    const worksheet = workbook.worksheets[0];
    if (!worksheet) return [];

    const headers: string[] = [];
    const headerRow = worksheet.getRow(1);
    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const headerVal = normalizeCellValue(cell.value);
        headers[colNumber] = String(headerVal ?? "").trim();
    });

    const results: T[] = [];
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber === 1) return;
        const obj: Record<string, unknown> = {};
        let hasValue = false;

        headers.forEach((header, colNumber) => {
            if (!header) return;
            const rawVal = normalizeCellValue(row.getCell(colNumber).value);
            if (rawVal !== "" && rawVal !== null && rawVal !== undefined) {
                hasValue = true;
            }
            obj[header] = rawVal;
        });

        if (hasValue) {
            results.push(obj as T);
        }
    });

    return results;
}

export function formatInvoiceForExport(invoices: Invoice[]) {
    return invoices.map(inv => ({
        "Número": inv.number,
        "Cliente": inv.clientName || "N/A",
        "RNC": inv.clientRnc || "N/A",
        "Fecha": inv.issueDate?.seconds ? format(new Date(inv.issueDate.seconds * 1000), "dd/MM/yyyy", { locale: es }) : "N/A",
        "Vencimiento": inv.dueDate?.seconds ? format(new Date(inv.dueDate.seconds * 1000), "dd/MM/yyyy", { locale: es }) : "N/A",
        "Subtotal": inv.subtotal,
        "ITBIS": inv.taxTotal,
        "Total": inv.total,
        "Estado": inv.status === "PAID" ? "Pagada" : inv.status === "CANCELLED" ? "Cancelada" : "Pendiente",
        "Notas": inv.notes || ""
    }));
}

export function formatPaymentForExport(payments: Payment[]) {
    return payments.map(pay => ({
        "Número": pay.number,
        "Cliente": pay.clientName,
        "Monto": pay.amount,
        "Método": pay.method,
        "Referencia": pay.reference || "N/A",
        "Fecha": pay.date?.seconds ? format(new Date(pay.date.seconds * 1000), "dd/MM/yyyy HH:mm", { locale: es }) : "N/A",
        "Factura Asociada": pay.invoiceId || "N/A"
    }));
}

export function formatClientForExport(clients: Client[]) {
    return clients.map(client => ({
        "Nombre Comercial": client.nombreComercial,
        "RNC": client.rnc || "N/A",
        "Contacto": client.personaContacto,
        "Teléfono": client.telefonoContacto,
        "Email": client.emailContacto || "N/A",
        "Tipo": client.tipoCliente,
        "Dirección": client.direccion || "N/A"
    }));
}
