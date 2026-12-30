import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/firebase", () => ({
    db: {},
    storage: {},
    auth: { currentUser: null },
}));

vi.mock("@/lib/inventory-service", () => ({
    registerMovement: vi.fn(),
}));

import { validatePurchaseIntegrity } from "@/lib/purchase-service";

describe("Purchase mathematical integrity", () => {
    it("accepts matching item sums, subtotal, tax, and total within rounding tolerance", () => {
        expect(() =>
            validatePurchaseIntegrity({
                items: [{ total: 1000 }, { total: 500.02 }],
                subtotal: 1500.0,
                tax: 270.0,
                total: 1770.0,
            })
        ).not.toThrow();
    });

    it("rejects mismatched subtotal beyond 0.05 tolerance", () => {
        expect(() =>
            validatePurchaseIntegrity({
                items: [{ total: 1000 }],
                subtotal: 1100,
                tax: 198,
                total: 1298,
            })
        ).toThrow(/Integrity Error: Sum of items/);
    });

    it("rejects mismatched total beyond 0.05 tolerance", () => {
        expect(() =>
            validatePurchaseIntegrity({
                items: [{ total: 1000 }],
                subtotal: 1000,
                tax: 180,
                total: 1250,
            })
        ).toThrow(/Integrity Error: Subtotal \+ Tax/);
    });
});
