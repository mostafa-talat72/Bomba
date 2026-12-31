import net from "node:net";
import dns from "node:dns/promises";
import { readEnvSecret } from "./secret.js";
import Logger from "../middleware/logger.js";

/**
 * فحص توفّر الاتصال بخادم البريد (SMTP) قبل الإرسال.
 *
 * لماذا SMTP وليس google.com؟ لأن الإنترنت قد يكون شغالًا بينما منفذ البريد
 * محجوب أو اسم الخادم لا يُحلّ — والفحص الحقيقي في النهاية هو نجاح sendMail.
 * هذا الفحص يوفّر وقت الانتظار ويعطي سببًا واضحًا (OFFLINE) لإعادة المحاولة.
 */

const DEFAULT_TIMEOUT_MS = Math.max(
    500,
    parseInt(process.env.EMAIL_CONNECTIVITY_TIMEOUT_MS || "3500", 10) || 3500
);
const CACHE_TTL_MS = Math.max(
    0,
    parseInt(process.env.EMAIL_CONNECTIVITY_CACHE_MS || "30000", 10) || 0
);

const cache = new Map();

export function getSmtpTarget() {
    const host = readEnvSecret("EMAIL_HOST_ENC", "EMAIL_HOST");
    const port =
        parseInt(readEnvSecret("EMAIL_PORT_ENC", "EMAIL_PORT") || "587", 10) ||
        587;
    return { host, port };
}

function withTimeout(promise, ms, timeoutValue) {
    let timer;
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(timeoutValue), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function tcpProbe(host, port, timeoutMs) {
    return new Promise((resolve) => {
        let settled = false;
        const socket = new net.Socket();

        const finish = (online, extra = {}) => {
            if (settled) return;
            settled = true;
            try {
                socket.destroy();
            } catch {}
            resolve({ online, host, port, ...extra });
        };

        socket.setTimeout(timeoutMs);
        socket.once("connect", () => finish(true));
        socket.once("timeout", () =>
            finish(false, { reason: "timeout", code: "ETIMEDOUT" })
        );
        socket.once("error", (error) =>
            finish(false, {
                reason: "socket-error",
                code: error?.code || "SOCKET_ERROR",
                message: error?.message,
            })
        );

        try {
            socket.connect(port, host);
        } catch (error) {
            finish(false, {
                reason: "connect-failed",
                code: error?.code || "CONNECT_FAILED",
                message: error?.message,
            });
        }
    });
}

/**
 * @returns {Promise<{online:boolean, reason:string, code?:string, host?:string, port?:number, checkedAt:Date}>}
 */
export async function checkSmtpReachable(options = {}) {
    const target = options.host
        ? { host: options.host, port: options.port || 587 }
        : getSmtpTarget();
    const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    const force = options.force === true;
    const checkedAt = new Date();

    if (!target.host) {
        return {
            online: false,
            reason: "not-configured",
            code: "NO_CONFIG",
            checkedAt,
        };
    }

    const key = `${target.host}:${target.port}`;
    const cached = cache.get(key);
    if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
        return { ...cached.result, checkedAt };
    }

    const finish = (result) => {
        const final = { ...result, checkedAt };
        cache.set(key, { at: Date.now(), result: final });
        return final;
    };

    // 1) حلّ الاسم أولًا لتمييز انقطاع DNS عن رفض المنفذ
    try {
        await withTimeout(
            dns.lookup(target.host),
            timeoutMs,
            new Error("DNS_TIMEOUT")
        );
    } catch (error) {
        Logger.warn("Email connectivity: DNS lookup failed", {
            host: target.host,
            code: error?.code || error?.message,
        });
        return finish({
            online: false,
            reason: "dns",
            code: error?.code || "DNS_FAILED",
            host: target.host,
            port: target.port,
        });
    }

    // 2) فتح اتصال TCP فعلي بالمنفذ
    const probe = await tcpProbe(target.host, target.port, timeoutMs);
    if (probe.online) {
        return finish({
            online: true,
            reason: "reachable",
            host: target.host,
            port: target.port,
        });
    }

    Logger.warn("Email connectivity: SMTP endpoint unreachable", probe);
    return finish({
        ...probe,
        reason: probe.reason || "unreachable",
    });
}

export function resetConnectivityCache() {
    cache.clear();
}

const NETWORK_CODES = new Set([
    "ENOTFOUND",
    "EAI_AGAIN",
    "ETIMEDOUT",
    "ETIMEOUT",
    "ECONNREFUSED",
    "ECONNRESET",
    "EPIPE",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ENETDOWN",
    "ESOCKET",
    "DNS_FAILED",
    "DNS_TIMEOUT",
]);

const AUTH_PATTERN =
    /invalid login|authentication failed|username and password not accepted|bad credentials|EAUTH/i;
const CONFIG_PATTERN =
    /email configuration not found|email transporter not configured|email service not configured|email configuration failed/i;

/**
 * تصنيف خطأ الإرسال: هل يستحق إعادة المحاولة أم لا؟
 */
export function classifyEmailError(error) {
    if (!error) return { retryable: true, code: "UNKNOWN" };

    const code = String(error.code || "").toUpperCase();
    const message = String(error.message || error.error || "");
    const responseCode = Number(error.responseCode || 0);

    if (code === "EAUTH" || AUTH_PATTERN.test(message) || responseCode === 535 || responseCode === 534) {
        return { retryable: false, code: "AUTH" };
    }
    if (CONFIG_PATTERN.test(message)) {
        return { retryable: false, code: "CONFIG" };
    }
    if (code === "EENVELOPE" || responseCode === 550 || responseCode === 551 || responseCode === 553) {
        return { retryable: false, code: "RECIPIENT_REJECTED" };
    }
    if (NETWORK_CODES.has(code) || /getaddrinfo|network|socket hang up|timed?\s*out/i.test(message)) {
        return { retryable: true, code: "NETWORK" };
    }
    if (responseCode >= 400 && responseCode < 500) {
        return { retryable: true, code: "SMTP_TEMP" };
    }
    if (responseCode >= 500) {
        return { retryable: false, code: "SMTP_PERMANENT" };
    }
    return { retryable: true, code: code || "UNKNOWN" };
}
