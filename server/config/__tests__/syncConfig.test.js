import { afterEach, describe, expect, it } from "vitest";
import syncConfig, {
    INTERNAL_COLLECTIONS,
    getExcludedCollections,
    isCollectionExcluded,
    updateExcludedCollections,
} from "../syncConfig.js";

/**
 * EmailOutbox is a device-local delivery queue. If it is copied to Atlas or a
 * LAN peer, a second device may send the same report again. These tests lock
 * in the guarantee that it can never be synced or removed from the exclusion
 * lists through the settings API.
 */

const originalOneWay = [...syncConfig.excludedCollections];
const originalBidirectional = [
    ...(syncConfig.bidirectionalSync?.excludedCollections || []),
];

afterEach(() => {
    syncConfig.excludedCollections = [...originalOneWay];
    syncConfig.bidirectionalSync.excludedCollections = [...originalBidirectional];
});

describe("syncConfig local-only collections", () => {
    it("ships with emailoutboxes excluded by default", () => {
        expect(INTERNAL_COLLECTIONS).toContain("emailoutboxes");
        expect(syncConfig.excludedCollections).toContain("emailoutboxes");
        expect(syncConfig.bidirectionalSync.excludedCollections).toContain(
            "emailoutboxes"
        );
    });

    it("reports emailoutboxes as excluded in both directions", () => {
        expect(isCollectionExcluded("emailoutboxes")).toBe(true);
        expect(
            isCollectionExcluded("emailoutboxes", { bidirectional: true })
        ).toBe(true);
        expect(isCollectionExcluded("bills")).toBe(false);
    });

    it("keeps emailoutboxes when the operator replaces the exclusion list", () => {
        syncConfig.excludedCollections = [];
        syncConfig.bidirectionalSync.excludedCollections = [];

        updateExcludedCollections(["auditlogs"]);
        expect(syncConfig.excludedCollections).toContain("emailoutboxes");
        expect(syncConfig.excludedCollections).toContain("auditlogs");

        updateExcludedCollections(["sessions"], true);
        expect(syncConfig.bidirectionalSync.excludedCollections).toContain(
            "emailoutboxes"
        );
        expect(syncConfig.bidirectionalSync.excludedCollections).toContain(
            "sessions"
        );
    });

    it("includes emailoutboxes in the combined exclusion view", () => {
        const { combined } = getExcludedCollections();
        expect(combined).toContain("emailoutboxes");
    });
});
