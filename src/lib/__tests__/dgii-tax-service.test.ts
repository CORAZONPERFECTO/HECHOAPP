import { describe, expect, it } from "vitest";
import {
    buildFormato606,
    buildFormato607,
    cleanRnc,
    formatDateToAAAAMMDD,
    mapPaymentMethodToDgii,
} from "@/lib/dgii-tax-service";
import type { Purchase } from "@/types/purchase";
import type { Invoice } from "@/types/schema";

describe("DGII Formato 606 & 607 service", () => {
    it("cleans RNC and Cedula and classifies tipoId", () => {
        expect(cleanRnc("1-31-94753-2")).toEqual({ rnc: "131947532", tipoId: "1" });
        expect(cleanRnc("001-0000001-7")).toEqual({ rnc: "00100000017", tipoId: "2" });
        expect(cleanRnc("")).toEqual({ rnc: "131947532", tipoId: "1" });
    });

    it("formats dates to AAAAMMDD and maps payment methods", () => {
        expect(formatDateToAAAAMMDD(new Date(2026, 11, 29))).toBe("20261229");
        expect(mapPaymentMethodToDgii("CASH")).toBe("01");
        expect(mapPaymentMethodToDgii("TRANSFER")).toBe("02");
        expect(mapPaymentMethodToDgii("CARD")).toBe("03");
    });

    it("builds valid DGII Formato 606 header, totals, ITBIS net of propina, and CAPEX classification", () => {
        const purchases = [
            {
                id: "p1",
                providerName: "Ferretería Ochoa",
                rnc: "101000001",
                eNcf: "E310000000001",
                date: new Date(2026, 10, 15),
                subtotal: 1000,
                tax: 180,
                total: 1180,
                paymentMethod: "CARD",
                expenseType: "OPEX_TICKET",
                items: [{ description: "Cobre 3/8", quantity: 1, unitPrice: 1000, total: 1000, classification: "MATERIAL_INVENTARIO" }],
            },
            {
                id: "p2",
                providerName: "Equipos HVAC RD",
                rnc: "101000002",
                ncf: "B0100000099",
                date: new Date(2026, 10, 20),
                subtotal: 20000,
                tax: 3600,
                total: 23600,
                paymentMethod: "TRANSFER",
                expenseType: "CAPEX_EQUIPO",
                items: [{ description: "Split Inverter 24k BTU", quantity: 1, unitPrice: 20000, total: 20000, classification: "ACTIVO_CAPEX" }],
            },
        ] as unknown as Purchase[];

        const result = buildFormato606(purchases, "131947532", "202611");

        expect(result.rows).toHaveLength(2);
        expect(result.totalMonto).toBe(24780);
        expect(result.totalItbis).toBe(3780);
        expect(result.rows[0].tipoBienesServicios).toBe("09");
        expect(result.rows[0].montoBienes).toBe(1000);
        expect(result.rows[1].tipoBienesServicios).toBe("10"); // CAPEX asset
        expect(result.txt.startsWith("606|131947532|202611|2|24780.00\r\n")).toBe(true);
    });

    it("builds valid DGII Formato 607 header, totals, and payment method breakdown", () => {
        const invoices = [
            {
                id: "inv1",
                clientRnc: "101000009",
                ncf: "B0100000100",
                issueDate: new Date(2026, 10, 10),
                subtotal: 5000,
                taxTotal: 900,
                total: 5900,
                paymentMethod: "TRANSFER",
                status: "PAID",
            },
            {
                id: "inv2",
                clientRnc: "101000010",
                ncf: "B0100000101",
                issueDate: new Date(2026, 10, 12),
                subtotal: 2000,
                taxTotal: 360,
                total: 2360,
                paymentMethod: "CARD",
                status: "PAID",
            },
        ] as unknown as Invoice[];

        const result = buildFormato607(invoices, "131947532", "202611");

        expect(result.rows).toHaveLength(2);
        expect(result.totalMonto).toBe(8260);
        expect(result.totalItbis).toBe(1260);
        expect(result.rows[0].montoChequeTransf).toBe(5900);
        expect(result.rows[1].montoTarjeta).toBe(2360);
        expect(result.txt.startsWith("607|131947532|202611|2|8260.00\r\n")).toBe(true);
    });
});
