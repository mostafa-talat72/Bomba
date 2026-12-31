import express from "express";
import Logger from "../middleware/logger.js";

// Client error sink: the browser posts render/runtime failures here so they
// appear in the server log (PM2/stdout). Deliberately:
//   - public (an error may happen before/after auth), but per-IP throttled;
//   - LOG ONLY: no MongoDB writes, no audit records, no sync participation;
//   - payload clipped and scrubbed so tokens/passwords never reach the log.
const router = express.Router();

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 20;
const buckets = new Map(); // ip -> { count, resetAt }

function clientIp(req) {
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    return forwarded || String(req.socket?.remoteAddress || "unknown").replace(/^::ffff:/, "");
}

function allow(ip) {
    const now = Date.now();
    const bucket = buckets.get(ip);
    if (!bucket || now >= bucket.resetAt) {
        buckets.set(ip, { count: 1, resetAt: now + WINDOW_MS });
        return true;
    }
    bucket.count += 1;
    return bucket.count <= MAX_PER_WINDOW;
}

// Keep the map from growing on long-running servers.
const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [ip, bucket] of buckets) {
        if (now >= bucket.resetAt) buckets.delete(ip);
    }
}, 5 * 60_000);
cleanupTimer.unref?.();

function clip(value, max) {
    if (typeof value !== "string") return "";
    return value.length > max ? `${value.slice(0, max)}…` : value;
}

const SECRET_PATTERN =
    /(authorization|bearer|token|password|passwd|secret|api[_-]?key|refreshtoken|cookie)\s*[:=]\s*[^\s,;]+/gi;

function scrub(text) {
    return String(text || "").replace(SECRET_PATTERN, "$1: [redacted]");
}

router.post("/", (req, res) => {
    try {
        const ip = clientIp(req);
        if (!allow(ip)) {
            return res.status(429).json({ success: false, message: "too many client errors" });
        }

        const body = req.body || {};
        const message = clip(scrub(body.message), 1000) || "(no message)";
        const entry = {
            at: new Date().toISOString(),
            errorId: clip(body.errorId, 40),
            ip,
            buildId: clip(body.buildId, 100),
            source: clip(body.source, 100),
            url: clip(body.url, 300),
            language: clip(body.language, 20),
            platform: clip(body.platform, 20),
            online: body.online === true,
            message,
            stack: clip(scrub(body.stack), 8000),
            componentStack: clip(scrub(body.componentStack), 8000),
            userAgent: clip(req.headers["user-agent"], 400),
        };

        // Visible even when ENABLE_LOGGING is off (production diagnosis).
        console.error("[CLIENT-ERROR]", JSON.stringify(entry));
        Logger.error("Client error:", entry.message, {
            errorId: entry.errorId,
            buildId: entry.buildId,
            url: entry.url,
        });

        return res.status(202).json({ success: true, errorId: entry.errorId || null });
    } catch {
        // Never let diagnostics break the request path.
        return res.status(204).end();
    }
});

export default router;
