import { describe, it, expect } from "vitest";
import {
    round2,
    roundSessionCost,
    percentAmount,
    normalizeMoney,
    clampMoney,
    moneyEquals,
    coversAmount,
} from "../money.js";

describe("round2", () => {
    it("eliminates floating point noise", () => {
        expect(round2(0.1 + 0.2)).toBe(0.3);
        expect(round2(19.999999999)).toBe(20);
        expect(round2(2.675)).toBe(2.68);
    });

    it("returns 0 for non-numeric input", () => {
        expect(round2(undefined)).toBe(0);
        expect(round2(null)).toBe(0);
        expect(round2("abc")).toBe(0);
        expect(round2(Number.NaN)).toBe(0);
    });

    it("handles negatives by rounding to nearest cent", () => {
        expect(round2(-1.005)).toBe(-1);
        expect(round2(-2.675)).toBe(-2.67);
    });
});

describe("roundSessionCost", () => {
    it("rounds session cost to the nearest whole pound", () => {
        expect(roundSessionCost(12.4)).toBe(12);
        expect(roundSessionCost(12.5)).toBe(13);
        expect(roundSessionCost(0)).toBe(0);
        expect(roundSessionCost("9.9")).toBe(10);
    });
});

describe("percentAmount", () => {
    it("computes a two-decimal percentage amount", () => {
        expect(percentAmount(199.99, 10)).toBe(20);
        expect(percentAmount(100, 33.333)).toBe(33.33);
    });

    it("clamps the percentage into [0, 100]", () => {
        expect(percentAmount(100, -5)).toBe(0);
        expect(percentAmount(100, 150)).toBe(100);
        expect(percentAmount(100, undefined)).toBe(0);
    });
});

describe("normalizeMoney", () => {
    it("never returns a negative amount", () => {
        expect(normalizeMoney(-10)).toBe(0);
        expect(normalizeMoney(10.005)).toBe(10.01);
        expect(normalizeMoney("4.2")).toBe(4.2);
    });
});

describe("clampMoney", () => {
    it("clamps within bounds and rounds to cents", () => {
        expect(clampMoney(15, 0, 10)).toBe(10);
        expect(clampMoney(-1, 0, 10)).toBe(0);
        expect(clampMoney(5.555, 0, 10)).toBe(5.56);
    });
});

describe("moneyEquals", () => {
    it("uses a half-cent epsilon instead of strict equality", () => {
        expect(moneyEquals(0.1 + 0.2, 0.3)).toBe(true);
        expect(moneyEquals(10.001, 10)).toBe(true);
        expect(moneyEquals(10.01, 10)).toBe(false);
    });
});

describe("coversAmount", () => {
    it("accepts a sub-cent shortfall", () => {
        expect(coversAmount(99.996, 100)).toBe(true);
        expect(coversAmount(100, 100)).toBe(true);
        expect(coversAmount(99.99, 100)).toBe(false);
    });
});
