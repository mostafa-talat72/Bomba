import { describe, it, expect, afterEach } from "vitest";
import net from "node:net";
import {
    checkSmtpReachable,
    resetConnectivityCache,
    classifyEmailError,
} from "../connectivity.js";

function startTcpServer() {
    return new Promise((resolve) => {
        const sockets = new Set();
        const server = net.createServer((socket) => {
            sockets.add(socket);
            socket.on("close", () => sockets.delete(socket));
        });
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            resolve({
                port,
                close: () =>
                    new Promise((done) => {
                        for (const socket of sockets) socket.destroy();
                        server.close(done);
                    }),
            });
        });
    });
}

describe("checkSmtpReachable", () => {
    afterEach(() => resetConnectivityCache());

    it("returns online when the SMTP endpoint accepts a TCP connection", async () => {
        const server = await startTcpServer();
        try {
            const result = await checkSmtpReachable({
                host: "127.0.0.1",
                port: server.port,
                timeoutMs: 1000,
                force: true,
            });
            expect(result.online).toBe(true);
            expect(result.reason).toBe("reachable");
        } finally {
            await server.close();
        }
    });

    it("returns offline when nothing is listening on the port", async () => {
        const server = await startTcpServer();
        const { port } = server;
        await server.close();

        const result = await checkSmtpReachable({
            host: "127.0.0.1",
            port,
            timeoutMs: 1000,
            force: true,
        });
        expect(result.online).toBe(false);
        expect(result.code).toBe("ECONNREFUSED");
    });

    it("reports not-configured when no SMTP host is set", async () => {
        const previous = process.env.EMAIL_HOST;
        delete process.env.EMAIL_HOST;
        try {
            const result = await checkSmtpReachable({ force: true });
            expect(result.online).toBe(false);
            expect(result.reason).toBe("not-configured");
        } finally {
            if (previous !== undefined) process.env.EMAIL_HOST = previous;
        }
    });
});

describe("classifyEmailError", () => {
    it("classifies network errors as retryable", () => {
        expect(classifyEmailError({ code: "ENOTFOUND" })).toEqual({
            retryable: true,
            code: "NETWORK",
        });
        expect(classifyEmailError({ code: "ETIMEDOUT" }).retryable).toBe(true);
    });

    it("classifies auth errors as permanent", () => {
        expect(
            classifyEmailError({
                code: "EAUTH",
                message: "Invalid login: 535 authentication failed",
                responseCode: 535,
            })
        ).toEqual({ retryable: false, code: "AUTH" });
    });

    it("classifies rejected recipients as permanent", () => {
        expect(
            classifyEmailError({
                code: "EENVELOPE",
                message: "550 mailbox unavailable",
                responseCode: 550,
            }).retryable
        ).toBe(false);
    });

    it("classifies temporary SMTP responses as retryable", () => {
        expect(
            classifyEmailError({ responseCode: 451, message: "try again later" })
        ).toEqual({ retryable: true, code: "SMTP_TEMP" });
    });

    it("classifies missing configuration as permanent", () => {
        expect(
            classifyEmailError({ message: "Email transporter not configured" })
        ).toEqual({ retryable: false, code: "CONFIG" });
    });
});
