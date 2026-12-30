import { describe, expect, it } from "vitest";
import {
    validateRNC,
    validateCedula,
    validateRNCorCedula,
    validateENCF,
    validateNCF,
} from "@/lib/dominican-val";

describe("Dominican fiscal validation (DGII)", () => {
    it("validates official 9-digit RNC using Modulo 11", () => {
        expect(validateRNC("131947532")).toBe(true); // HECHO SRL
        expect(validateRNC("1-31-94753-2")).toBe(true); // Formatted with hyphens
        expect(validateRNC("131947533")).toBe(false); // Wrong check digit
        expect(validateRNC("12345")).toBe(false); // Too short
    });

    it("validates 11-digit Dominican Cedula using Modulo 10", () => {
        // Compute a mathematically valid cedula check digit: 0010000001 -> weighted sum = 0+0+1+0+0+0+0+0+0+2 = 3 -> check digit = 7
        expect(validateCedula("00100000017")).toBe(true);
        expect(validateCedula("001-0000001-7")).toBe(true);
        expect(validateCedula("00100000018")).toBe(false);
        expect(validateCedula("00000000000")).toBe(false);
    });

    it("auto-detects RNC or Cedula in validateRNCorCedula", () => {
        expect(validateRNCorCedula("131947532")).toBe(true);
        expect(validateRNCorCedula("001-0000001-7")).toBe(true);
        expect(validateRNCorCedula("1234567890")).toBe(false);
    });

    it("validates traditional NCF (B + 10 digits) and electronic e-NCF (E + 10..12 digits)", () => {
        expect(validateNCF("B0100000001")).toBe(true);
        expect(validateNCF("b0200001234")).toBe(true);
        expect(validateNCF("B01000001")).toBe(false);
        expect(validateNCF("E310000000001")).toBe(false);

        expect(validateENCF("E310000000001")).toBe(true); // 13 chars official DGII e-CF
        expect(validateENCF("e3200000001")).toBe(true); // 11 chars shortened
        expect(validateENCF("B0100000001")).toBe(false);
    });
});
