import { describe, expect, it } from "vitest";
import { canTransition, getNextStatus, validateTicketState } from "@/lib/service-state-machine";
import type { ServiceTicket } from "@/types/service";

describe("Service ticket state machine", () => {
    it("allows valid workflow transitions and blocks invalid jumps", () => {
        expect(canTransition("CREATED", "SCHEDULED")).toBe(true);
        expect(canTransition("SCHEDULED", "ON_SITE")).toBe(true);
        expect(canTransition("DIAGNOSIS_IN_PROGRESS", "QUOTE_DRAFTED")).toBe(true);
        expect(canTransition("PAYMENT_VERIFIED", "CLOSED")).toBe(true);

        expect(canTransition("CREATED", "WORK_DONE")).toBe(false);
        expect(canTransition("CLOSED", "CREATED")).toBe(false);
    });

    it("computes next status for agent workflow actions", () => {
        expect(getNextStatus("CREATED", "SCHEDULE")).toBe("SCHEDULED");
        expect(getNextStatus("SCHEDULED", "ARRIVE")).toBe("ON_SITE");
        expect(getNextStatus("QUOTE_DRAFTED", "REQUEST_APPROVAL")).toBe("PENDING_ADMIN_APPROVAL");
        expect(getNextStatus("QUOTE_DRAFTED", "SEND_QUOTE")).toBe("QUOTE_SENT");
        expect(getNextStatus("CREATED", "UNKNOWN_ACTION")).toBeNull();
    });

    it("flags QUOTE_SENT tickets missing currentQuoteId", () => {
        const invalidTicket = { serviceStatus: "QUOTE_SENT" } as ServiceTicket;
        expect(validateTicketState(invalidTicket)).toHaveLength(1);

        const validTicket = { serviceStatus: "QUOTE_SENT", currentQuoteId: "q-123" } as ServiceTicket;
        expect(validateTicketState(validTicket)).toHaveLength(0);
    });
});
