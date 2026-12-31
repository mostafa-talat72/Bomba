import { describe, it, expect } from "vitest";
import { planPayment } from "../paymentPolicy.js";

describe("planPayment — validation", () => {
    it("rejects zero or negative amounts", () => {
        expect(planPayment({ amount: 0, due: 100 }).code).toBe("INVALID_AMOUNT");
        expect(planPayment({ amount: -5, due: 100 }).code).toBe("INVALID_AMOUNT");
        expect(planPayment({ amount: "abc", due: 100 }).code).toBe("INVALID_AMOUNT");
    });

    it("rejects payment on an already settled bill", () => {
        const result = planPayment({ amount: 10, due: 0 });
        expect(result.ok).toBe(false);
        expect(result.code).toBe("ALREADY_PAID");
        expect(result.due).toBe(0);
    });

    it("rejects overpayment beyond the POS rounding allowance", () => {
        const result = planPayment({ amount: 120, due: 100 });
        expect(result.ok).toBe(false);
        expect(result.code).toBe("OVERPAY");
        expect(result.due).toBe(100);
    });

    it("reports CONFLICT (not OVERPAY) when the client claims full settlement", () => {
        const result = planPayment({ amount: 120, due: 100, settleIntent: true });
        expect(result.ok).toBe(false);
        expect(result.code).toBe("CONFLICT");
    });
});

describe("planPayment — cash handling", () => {
    it("caps the applied amount at the due and returns the change", () => {
        const result = planPayment({ amount: 100.3, due: 100 });
        expect(result.ok).toBe(true);
        expect(result.appliedAmount).toBe(100);
        expect(result.change).toBe(0.3);
        expect(result.roundingCredit).toBe(0);
        expect(result.settled).toBe(true);
    });

    it("accepts an exact payment", () => {
        const result = planPayment({ amount: 250.75, due: 250.75 });
        expect(result.ok).toBe(true);
        expect(result.appliedAmount).toBe(250.75);
        expect(result.change).toBe(0);
        expect(result.settled).toBe(true);
    });

    it("accepts a partial payment without settling the bill", () => {
        const result = planPayment({ amount: 40, due: 100 });
        expect(result.ok).toBe(true);
        expect(result.appliedAmount).toBe(40);
        expect(result.roundingCredit).toBe(0);
        expect(result.settled).toBe(false);
    });
});

describe("planPayment — POS rounding credit", () => {
    it("turns a sub-half-pound shortfall into a non-cash rounding credit", () => {
        const result = planPayment({ amount: 100, due: 100.5, settleIntent: true });
        expect(result.ok).toBe(true);
        expect(result.appliedAmount).toBe(100);
        expect(result.roundingCredit).toBe(0.5);
        expect(result.settled).toBe(true);
    });

    it("rejects a shortfall larger than the rounding allowance", () => {
        const result = planPayment({ amount: 99, due: 100, settleIntent: true });
        expect(result.ok).toBe(false);
        expect(result.code).toBe("CONFLICT");
    });

    it("honours a custom rounding allowance", () => {
        const result = planPayment({ amount: 100, due: 100.75, settleIntent: true, maxRounding: 1 });
        expect(result.ok).toBe(true);
        expect(result.roundingCredit).toBe(0.75);
        expect(result.settled).toBe(true);
    });

    it("never grants rounding credit without a settle intent", () => {
        const result = planPayment({ amount: 100, due: 100.4, settleIntent: false });
        expect(result.ok).toBe(true);
        expect(result.roundingCredit).toBe(0);
        expect(result.settled).toBe(false);
    });
});
