import { describe, it, expect } from "vitest";
import {
    computeNextRetryAt,
    evaluateDeliveryResults,
    buildRunKey,
    buildReportKey,
    normalizeRecipients,
    RETRY_BACKOFF_MS,
} from "../reportDelivery.js";

const pendingRecipient = (email, language = "ar") => ({
    email,
    language,
    status: "pending",
    attempts: 0,
});

describe("normalizeRecipients", () => {
    it("deduplicates case-insensitively and preserves language", () => {
        const result = normalizeRecipients([
            "A@Example.com",
            { email: "a@example.com", language: "en" },
            { email: "b@example.com", language: "fr" },
        ]);
        expect(result).toHaveLength(2);
        expect(result[0]).toEqual({ email: "A@Example.com", language: "ar" });
        expect(result[1]).toEqual({ email: "b@example.com", language: "fr" });
    });
});

describe("buildRunKey / buildReportKey", () => {
    it("uses the date anchor for daily reports", () => {
        const runKey = buildRunKey({
            kind: "daily",
            organizationId: "org1",
            periodAnchor: new Date(2026, 9, 26, 8, 0, 0),
        });
        expect(runKey).toBe("daily:org1:2026-10-26");
        expect(buildReportKey({ runKey, scope: "ALL|1|1|1|1" })).toBe(
            "daily:org1:2026-10-26:ALL|1|1|1|1"
        );
    });

    it("accepts an explicit monthly anchor", () => {
        const runKey = buildRunKey({
            kind: "monthly",
            organizationId: "org1",
            periodAnchor: "2026-09",
        });
        expect(runKey).toBe("monthly:org1:2026-09");
        expect(buildReportKey({ runKey })).toBe("monthly:org1:2026-09:ALL");
    });
});

describe("computeNextRetryAt", () => {
    it("backs off exponentially and caps at the last delay", () => {
        const now = new Date("2026-10-26T10:00:00.000Z");
        expect(computeNextRetryAt(1, now).getTime() - now.getTime()).toBe(
            RETRY_BACKOFF_MS[0]
        );
        expect(computeNextRetryAt(3, now).getTime() - now.getTime()).toBe(
            RETRY_BACKOFF_MS[2]
        );
        expect(computeNextRetryAt(99, now).getTime() - now.getTime()).toBe(
            RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1]
        );
    });
});

describe("evaluateDeliveryResults", () => {
    const now = new Date("2026-10-26T10:00:00.000Z");

    it("keeps the report pending (with backoff) when the network is down", () => {
        const outcome = evaluateDeliveryResults({
            recipients: [pendingRecipient("a@example.com")],
            results: [
                {
                    email: "a@example.com",
                    success: false,
                    error: "getaddrinfo ENOTFOUND smtp.gmail.com",
                    code: "ENOTFOUND",
                },
            ],
            attempts: 0,
            now,
        });

        expect(outcome.status).toBe("pending");
        expect(outcome.recipients[0].status).toBe("failed");
        expect(outcome.recipients[0].retryable).toBe(true);
        expect(outcome.recipients[0].lastErrorCode).toBe("NETWORK");
        expect(outcome.nextRetryAt.getTime()).toBe(
            now.getTime() + RETRY_BACKOFF_MS[0]
        );
        expect(outcome.sentAt).toBeNull();
    });

    it("marks the report sent only when every recipient succeeds", () => {
        const outcome = evaluateDeliveryResults({
            recipients: [
                pendingRecipient("a@example.com"),
                pendingRecipient("b@example.com", "en"),
            ],
            results: [
                { email: "a@example.com", success: true, messageId: "m1" },
                { email: "b@example.com", success: true, messageId: "m2" },
            ],
            attempts: 1,
            now,
        });

        expect(outcome.status).toBe("sent");
        expect(outcome.nextRetryAt).toBeNull();
        expect(outcome.sentAt).toEqual(now);
        expect(outcome.recipients.every((r) => r.status === "sent")).toBe(true);
    });

    it("marks partial success and retries only the failed recipient", () => {
        const outcome = evaluateDeliveryResults({
            recipients: [
                {
                    email: "a@example.com",
                    language: "ar",
                    status: "sent",
                    attempts: 1,
                    sentAt: now,
                },
                pendingRecipient("b@example.com", "en"),
            ],
            results: [
                {
                    email: "b@example.com",
                    success: false,
                    error: "socket hang up",
                    code: "ECONNRESET",
                },
            ],
            attempts: 2,
            now,
        });

        expect(outcome.status).toBe("partial");
        expect(outcome.recipients[0].status).toBe("sent");
        expect(outcome.recipients[1].status).toBe("failed");
        expect(outcome.nextRetryAt).not.toBeNull();
    });

    it("does not keep retrying authentication failures", () => {
        const outcome = evaluateDeliveryResults({
            recipients: [pendingRecipient("a@example.com")],
            results: [
                {
                    email: "a@example.com",
                    success: false,
                    error: "Invalid login: 535-5.7.8 Username and Password not accepted",
                    code: "EAUTH",
                    responseCode: 535,
                },
            ],
            attempts: 1,
            now,
        });

        expect(outcome.status).toBe("failed");
        expect(outcome.nextRetryAt).toBeNull();
        expect(outcome.lastErrorCode).toBe("AUTH");
        expect(outcome.recipients[0].retryable).toBe(false);
    });

    it("expires reports that stayed undelivered past their TTL", () => {
        const outcome = evaluateDeliveryResults({
            recipients: [pendingRecipient("a@example.com")],
            results: [
                {
                    email: "a@example.com",
                    success: false,
                    error: "timeout",
                    code: "ETIMEDOUT",
                },
            ],
            attempts: 4,
            now,
            expiresAt: new Date(now.getTime() - 1000),
        });

        expect(outcome.status).toBe("expired");
        expect(outcome.nextRetryAt).toBeNull();
    });

    it("treats a missing result as a retryable failure", () => {
        const outcome = evaluateDeliveryResults({
            recipients: [pendingRecipient("a@example.com")],
            results: [],
            attempts: 0,
            now,
        });

        expect(outcome.status).toBe("pending");
        expect(outcome.recipients[0].lastErrorCode).toBe("NO_RESULT");
        expect(outcome.recipients[0].retryable).toBe(true);
    });
});
