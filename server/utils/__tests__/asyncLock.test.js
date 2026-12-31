import { describe, it, expect } from "vitest";
import { withKeyLock, activeLockCount } from "../asyncLock.js";

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("withKeyLock", () => {
    it("serializes work on the same key (FIFO)", async () => {
        const order = [];
        const work = (id, delay) =>
            withKeyLock("bill:a", async () => {
                order.push(`start-${id}`);
                await tick(delay);
                order.push(`end-${id}`);
            });

        await Promise.all([work(1, 20), work(2, 1), work(3, 1)]);

        expect(order).toEqual(["start-1", "end-1", "start-2", "end-2", "start-3", "end-3"]);
        expect(activeLockCount()).toBe(0);
    });

    it("does not block work on different keys", async () => {
        const order = [];
        await Promise.all([
            withKeyLock("bill:a", async () => {
                await tick(20);
                order.push("a");
            }),
            withKeyLock("bill:b", async () => {
                order.push("b");
            }),
        ]);

        expect(order).toEqual(["b", "a"]);
        expect(activeLockCount()).toBe(0);
    });

    it("releases the lock when the task throws", async () => {
        await expect(
            withKeyLock("bill:err", async () => {
                throw new Error("boom");
            })
        ).rejects.toThrow("boom");

        const result = await withKeyLock("bill:err", async () => "ok");
        expect(result).toBe("ok");
        expect(activeLockCount()).toBe(0);
    });

    it("fails with LOCK_TIMEOUT when the wait exceeds the timeout", async () => {
        let release;
        const holder = withKeyLock("bill:busy", () => new Promise((resolve) => { release = resolve; }));
        await tick(5);

        await expect(
            withKeyLock("bill:busy", async () => "never", 20)
        ).rejects.toMatchObject({ code: "LOCK_TIMEOUT", statusCode: 409 });

        release();
        await holder;
        expect(activeLockCount()).toBe(0);
    });
});
