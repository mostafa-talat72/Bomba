import EmailOutbox from "../models/EmailOutbox.js";
import Organization from "../models/Organization.js";
import Logger from "../middleware/logger.js";
import {
    checkSmtpReachable,
    classifyEmailError,
} from "../utils/connectivity.js";

/**
 * Report Delivery Service — تسليم تقارير البريد بشكل موثوق.
 *
 * 1) enqueueReport() يحفظ نسخة التقرير في EmailOutbox قبل المحاولة (لا ضياع).
 * 2) attemptDelivery() يتحقق من الاتصال ثم يرسل للمستلمين المتبقين فقط.
 * 3) processDueRetries()/startReportDeliveryWorker() يعيد المحاولة تلقائيًا
 *    بفارق زمني متزايد، ويستأنف فورًا عند عودة الإنترنت.
 * 4) lastReportSentAt لا يُكتب إلا بعد نجاح كل مستلمي التشغيل.
 */

// 1m, 5m, 15m, 30m, 1h, 3h, 6h ثم 6h ثابتة
export const RETRY_BACKOFF_MS = [
    60 * 1000,
    5 * 60 * 1000,
    15 * 60 * 1000,
    30 * 60 * 1000,
    60 * 60 * 1000,
    3 * 60 * 60 * 1000,
    6 * 60 * 60 * 1000,
];

const OFFLINE_PROBE_MS = Math.max(
    10 * 1000,
    parseInt(process.env.EMAIL_RETRY_OFFLINE_INTERVAL_MS || "60000", 10) ||
        60000
);
const MAX_DELIVERY_ATTEMPTS = Math.max(
    1,
    parseInt(process.env.EMAIL_RETRY_MAX_ATTEMPTS || "30", 10) || 30
);
const LOCK_STALE_MS = 5 * 60 * 1000;
const INSTANCE_ID = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

function hoursFromEnv(name, fallback) {
    const value = parseInt(process.env[name] || String(fallback), 10);
    return (Number.isFinite(value) && value > 0 ? value : fallback) * 60 * 60 * 1000;
}

export const DAILY_TTL_MS = hoursFromEnv("EMAIL_RETRY_DAILY_TTL_HOURS", 24);
export const MONTHLY_TTL_MS = hoursFromEnv("EMAIL_RETRY_MONTHLY_TTL_HOURS", 72);

// ---------------------------------------------------------------------------
// Helpers (pure — قابلة للاختبار بدون قاعدة بيانات)
// ---------------------------------------------------------------------------

export function dateAnchor(date = new Date()) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
    ).padStart(2, "0")}`;
}

export function monthAnchor(date = new Date()) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function buildRunKey({ kind, organizationId, periodAnchor }) {
    const anchor =
        typeof periodAnchor === "string"
            ? periodAnchor
            : dateAnchor(periodAnchor);
    return `${kind}:${String(organizationId)}:${anchor}`;
}

export function buildReportKey({ runKey, scope = "ALL" }) {
    return `${runKey}:${scope || "ALL"}`;
}

export function computeNextRetryAt(attempts, now = new Date()) {
    const index = Math.min(
        RETRY_BACKOFF_MS.length - 1,
        Math.max(0, (Number(attempts) || 1) - 1)
    );
    return new Date(new Date(now).getTime() + RETRY_BACKOFF_MS[index]);
}

export function normalizeRecipients(recipients = [], defaultLanguage = "ar") {
    const seen = new Set();
    const result = [];
    for (const item of recipients) {
        const email =
            typeof item === "string" ? item : item?.email;
        if (!email) continue;
        const normalizedEmail = String(email).trim();
        if (!normalizedEmail) continue;
        const key = normalizedEmail.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
            email: normalizedEmail,
            language:
                (typeof item === "object" && item?.language) ||
                defaultLanguage ||
                "ar",
        });
    }
    return result;
}

function toPlainRecipient(recipient) {
    if (!recipient) return null;
    if (typeof recipient.toObject === "function") return recipient.toObject();
    return { ...recipient };
}

/**
 * يدمج نتائج sendDailyReport/sendMonthlyReport مع حالة المستلمين الحالية.
 * يُرجع الحالة النهائية للتقرير والحقول التي ستُحفظ.
 */
export function evaluateDeliveryResults({
    recipients = [],
    results = [],
    attempts = 0,
    now = new Date(),
    expiresAt = null,
    maxAttempts = MAX_DELIVERY_ATTEMPTS,
}) {
    const byEmail = new Map();
    for (const result of Array.isArray(results) ? results : []) {
        if (!result?.email) continue;
        byEmail.set(String(result.email).trim().toLowerCase(), result);
    }

    const updated = recipients.map((raw) => {
        const recipient = toPlainRecipient(raw);
        if (!recipient) return null;
        if (recipient.status === "sent") return recipient;

        const result = byEmail.get(String(recipient.email).toLowerCase());
        const attemptCount = (Number(recipient.attempts) || 0) + 1;

        if (!result) {
            return {
                ...recipient,
                status: "failed",
                retryable: true,
                attempts: attemptCount,
                lastError: "لم يتم تنفيذ الإرسال لهذا المستلم",
                lastErrorCode: "NO_RESULT",
                lastAttemptAt: now,
            };
        }

        if (result.success) {
            return {
                ...recipient,
                status: "sent",
                retryable: false,
                attempts: attemptCount,
                messageId: result.messageId,
                lastError: undefined,
                lastErrorCode: undefined,
                lastAttemptAt: now,
                sentAt: now,
            };
        }

        const classification = classifyEmailError(result);
        return {
            ...recipient,
            status: "failed",
            retryable: classification.retryable,
            attempts: attemptCount,
            lastError: result.error || "فشل إرسال البريد",
            lastErrorCode: classification.code,
            lastAttemptAt: now,
        };
    }).filter(Boolean);

    const total = updated.length;
    const sent = updated.filter((r) => r.status === "sent");
    const unsent = updated.filter((r) => r.status !== "sent");
    const retryableUnsent = unsent.filter((r) => r.retryable !== false);
    const nextAttempts = (Number(attempts) || 0) + 1;
    const firstError = unsent.find((r) => r.lastError);

    if (total > 0 && sent.length === total) {
        return {
            recipients: updated,
            status: "sent",
            attempts: nextAttempts,
            nextRetryAt: null,
            lastError: undefined,
            lastErrorCode: undefined,
            sentAt: now,
        };
    }

    const expired =
        expiresAt && new Date(expiresAt).getTime() <= new Date(now).getTime();

    if (expired) {
        return {
            recipients: updated,
            status: "expired",
            attempts: nextAttempts,
            nextRetryAt: null,
            lastError: "انتهت صلاحية التقرير قبل إتمام إرساله",
            lastErrorCode: "EXPIRED",
            sentAt: null,
        };
    }

    if (retryableUnsent.length === 0 || nextAttempts >= maxAttempts) {
        return {
            recipients: updated,
            status: "failed",
            attempts: nextAttempts,
            nextRetryAt: null,
            lastError:
                firstError?.lastError ||
                "فشل الإرسال لسبب غير قابل لإعادة المحاولة",
            lastErrorCode:
                firstError?.lastErrorCode ||
                (retryableUnsent.length === 0 ? "PERMANENT" : "MAX_ATTEMPTS"),
            sentAt: null,
        };
    }

    return {
        recipients: updated,
        status: sent.length > 0 ? "partial" : "pending",
        attempts: nextAttempts,
        nextRetryAt: computeNextRetryAt(nextAttempts, now),
        lastError: firstError?.lastError,
        lastErrorCode: firstError?.lastErrorCode,
        sentAt: null,
    };
}

// ---------------------------------------------------------------------------
// Database-backed delivery
// ---------------------------------------------------------------------------

let indexesReady = null;

export async function ensureOutboxIndexes() {
    if (!indexesReady) {
        indexesReady = EmailOutbox.createIndexes().catch((error) => {
            Logger.warn("EmailOutbox: failed to ensure indexes", {
                error: error.message,
            });
        });
    }
    return indexesReady;
}

async function deliver(job, pendingRecipients) {
    const payload = job.payload || {};
    const recipients = pendingRecipients.map((r) => ({
        email: r.email,
        language: r.language || payload.ownerLanguage || payload.language || "ar",
    }));

    if (job.kind === "daily") {
        const { sendDailyReport } = await import("../utils/email.js");
        // pdfBuffer = null ⇒ يُولّد PDF بلغة كل مستلم عند الإرسال
        return await sendDailyReport(
            payload.reportData,
            recipients,
            null,
            payload.ownerLanguage || "ar",
            payload.currency || "EGP",
            payload.payrollSummaryData || null,
            payload.allEmployeesPDFData || null
        );
    }

    const { sendMonthlyReport } = await import("../utils/email.js");
    return await sendMonthlyReport(
        payload.reportData,
        recipients,
        payload.language || payload.ownerLanguage || "ar",
        payload.currency || "EGP"
    );
}

async function markOrganizationSent(job, sentAt) {
    try {
        // لا نعلّم التشغيل كمُرسل إلا إذا لم يتبق أي تسليم غير مكتمل
        const unfinished = await EmailOutbox.countDocuments({
            runKey: job.runKey,
            status: { $ne: "sent" },
        });
        if (unfinished > 0) return false;

        const field =
            job.kind === "monthly"
                ? "reportSettings.lastMonthlyReportSentAt"
                : "reportSettings.lastReportSentAt";

        await Organization.updateOne(
            { _id: job.organization },
            { $max: { [field]: sentAt } }
        );
        return true;
    } catch (error) {
        Logger.warn("ReportDelivery: failed to update organization sent timestamp", {
            organizationId: String(job.organization),
            error: error.message,
        });
        return false;
    }
}

async function finalize(job, evaluation) {
    const updates = {
        recipients: evaluation.recipients,
        status: evaluation.status,
        attempts: evaluation.attempts,
        nextRetryAt: evaluation.nextRetryAt,
        lastError: evaluation.lastError,
        lastErrorCode: evaluation.lastErrorCode,
        lastAttemptAt: new Date(),
    };
    const update = { $set: updates };
    if (evaluation.sentAt) {
        updates.sentAt = evaluation.sentAt;
        // امسح أخطاء المحاولات السابقة بعد النجاح الكامل
        update.$unset = { lastError: "", lastErrorCode: "" };
    }

    await EmailOutbox.updateOne({ _id: job._id }, update);

    if (evaluation.status === "sent" && evaluation.sentAt) {
        await markOrganizationSent(job, evaluation.sentAt);
    }

    Logger.info("ReportDelivery: delivery attempt finished", {
        outboxId: String(job._id),
        kind: job.kind,
        reportKey: job.reportKey,
        status: evaluation.status,
        attempts: evaluation.attempts,
        nextRetryAt: evaluation.nextRetryAt,
        sentRecipients: evaluation.recipients.filter((r) => r.status === "sent")
            .length,
        totalRecipients: evaluation.recipients.length,
    });

    return await EmailOutbox.findById(job._id);
}

async function markOffline(job) {
    const nextRetryAt = new Date(Date.now() + OFFLINE_PROBE_MS);
    const update = {
        status: job.status === "partial" ? "partial" : "pending",
        lastAttemptAt: new Date(),
        lastError:
            "لا يوجد اتصال بالإنترنت — سيتم إعادة المحاولة تلقائيًا عند عودة الاتصال",
        lastErrorCode: "OFFLINE",
        nextRetryAt,
    };
    await EmailOutbox.updateOne({ _id: job._id }, { $set: update });
    Logger.warn("ReportDelivery: offline, report kept in outbox", {
        outboxId: String(job._id),
        nextRetryAt,
    });
    return await EmailOutbox.findById(job._id);
}

/**
 * يحفظ التقرير في الـ Outbox (مرة واحدة لكل مفتاح) ثم يحاول إرساله.
 */
export async function enqueueReport({
    organizationId,
    kind,
    runKey,
    reportKey,
    recipients,
    payload,
    periodStart = null,
    periodEnd = null,
    expiresAt = null,
    revive = false,
    attempt = true,
}) {
    const normalized = normalizeRecipients(
        recipients,
        payload?.ownerLanguage || payload?.language || "ar"
    );

    if (normalized.length === 0) {
        return {
            skipped: true,
            reason: "no-recipients",
            outbox: null,
            sent: 0,
            failed: 0,
        };
    }

    const now = new Date();
    const ttl = kind === "monthly" ? MONTHLY_TTL_MS : DAILY_TTL_MS;
    let outbox = null;

    // نضمن وجود فهرس التقرير الفريد قبل أول إدخال (يمنع التكرار)
    await ensureOutboxIndexes();

    try {
        outbox = await EmailOutbox.create({
            organization: organizationId,
            kind,
            runKey,
            reportKey,
            periodStart,
            periodEnd,
            recipients: normalized.map((r) => ({ ...r, status: "pending" })),
            payload,
            status: "pending",
            attempts: 0,
            nextRetryAt: now,
            expiresAt: expiresAt || new Date(now.getTime() + ttl),
        });
    } catch (error) {
        if (error?.code !== 11000) throw error;

        outbox = await EmailOutbox.findOne({ reportKey });
        if (!outbox) throw error;

        if (outbox.status === "sent") {
            return {
                skipped: true,
                reason: "already-sent",
                outbox,
                sent: outbox.recipients.length,
                failed: 0,
            };
        }

        if ((outbox.status === "failed" || outbox.status === "expired") && !revive) {
            return {
                skipped: true,
                reason: outbox.status,
                outbox,
                sent: outbox.recipients.filter((r) => r.status === "sent").length,
                failed: outbox.recipients.filter((r) => r.status !== "sent").length,
            };
        }

        // دمج أي مستلمين جدد
        const existingEmails = new Set(
            outbox.recipients.map((r) => String(r.email).toLowerCase())
        );
        for (const recipient of normalized) {
            if (!existingEmails.has(recipient.email.toLowerCase())) {
                outbox.recipients.push({ ...recipient, status: "pending" });
            }
        }

        const previousStatus = outbox.status;
        if (previousStatus === "failed" || previousStatus === "expired") {
            // إعادة تفعيل مقصودة (revive): أعد المستلمين غير المرسلين للانتظار
            outbox.status = "pending";
            outbox.lockedAt = null;
            outbox.lockedBy = null;
            outbox.lastError = undefined;
            outbox.lastErrorCode = undefined;
            outbox.expiresAt = new Date(now.getTime() + ttl);
            for (const recipient of outbox.recipients) {
                if (recipient.status !== "sent") {
                    recipient.status = "pending";
                    recipient.retryable = true;
                }
            }
        }
        outbox.nextRetryAt = now;
        if (!outbox.expiresAt) outbox.expiresAt = new Date(now.getTime() + ttl);
        await outbox.save();
    }

    if (!attempt) {
        return { skipped: false, outbox, sent: 0, failed: 0 };
    }

    const result = await attemptDelivery(outbox._id);
    const finalDoc = result.outbox || outbox;
    return {
        skipped: false,
        outbox: finalDoc,
        status: finalDoc?.status,
        sent: finalDoc?.recipients?.filter((r) => r.status === "sent").length || 0,
        failed:
            finalDoc?.recipients?.filter((r) => r.status !== "sent").length || 0,
    };
}

/**
 * محاولة تسليم واحدة. آمنة للاستدعاء المتوازي (قفل + حالة).
 */
export async function attemptDelivery(outboxId) {
    const staleBefore = new Date(Date.now() - LOCK_STALE_MS);
    const job = await EmailOutbox.findOneAndUpdate(
        {
            _id: outboxId,
            status: { $in: ["pending", "partial"] },
            $or: [
                { lockedAt: null },
                { lockedAt: { $exists: false } },
                { lockedAt: { $lt: staleBefore } },
            ],
        },
        { $set: { lockedAt: new Date(), lockedBy: INSTANCE_ID } },
        { new: true }
    );

    if (!job) {
        const current = await EmailOutbox.findById(outboxId);
        return {
            skipped: true,
            reason: "locked-or-final",
            outbox: current,
        };
    }

    try {
        if (
            job.expiresAt &&
            new Date(job.expiresAt).getTime() <= Date.now()
        ) {
            await EmailOutbox.updateOne(
                { _id: job._id },
                {
                    $set: {
                        status: "expired",
                        nextRetryAt: null,
                        lastAttemptAt: new Date(),
                        lastError:
                            "انتهت صلاحية التقرير قبل إتمام إرساله",
                        lastErrorCode: "EXPIRED",
                    },
                }
            );
            return {
                skipped: true,
                reason: "expired",
                outbox: await EmailOutbox.findById(job._id),
            };
        }

        const recipients = job.recipients.map(toPlainRecipient);
        const pending = recipients.filter((r) => r.status !== "sent");

        if (pending.length === 0) {
            const evaluation = evaluateDeliveryResults({
                recipients,
                results: [],
                attempts: job.attempts,
                expiresAt: job.expiresAt,
            });
            evaluation.status = "sent";
            evaluation.sentAt = job.sentAt || new Date();
            evaluation.nextRetryAt = null;
            return { outbox: await finalize(job, evaluation), sent: recipients.length };
        }

        const connectivity = await checkSmtpReachable();
        if (!connectivity.online && connectivity.reason !== "not-configured") {
            return { outbox: await markOffline(job), offline: true };
        }

        const results = await deliver(job, pending);
        const evaluation = evaluateDeliveryResults({
            recipients,
            results,
            attempts: job.attempts,
            expiresAt: job.expiresAt,
        });

        const updated = await finalize(job, evaluation);
        return {
            outbox: updated,
            sent: evaluation.recipients.filter((r) => r.status === "sent").length,
            failed: evaluation.recipients.filter((r) => r.status !== "sent")
                .length,
            status: evaluation.status,
        };
    } catch (error) {
        // خطأ غير متوقع: احتفظ بالتقرير وأعد المحاولة لاحقًا
        Logger.error("ReportDelivery: unexpected delivery error", {
            outboxId: String(job._id),
            error: error.message,
            stack: error.stack,
        });
        const attempts = (Number(job.attempts) || 0) + 1;
        const update = {
            attempts,
            lastAttemptAt: new Date(),
            lastError: error.message,
            lastErrorCode: classifyEmailError(error).code,
            nextRetryAt: computeNextRetryAt(attempts),
            status: job.status === "partial" ? "partial" : "pending",
        };
        await EmailOutbox.updateOne({ _id: job._id }, { $set: update }).catch(
            () => {}
        );
        return {
            outbox: await EmailOutbox.findById(job._id),
            error: error.message,
        };
    } finally {
        await EmailOutbox.updateOne(
            { _id: job._id },
            { $set: { lockedAt: null, lockedBy: null } }
        ).catch(() => {});
    }
}

/**
 * إعادة محاولة يدوية فورية (تُستخدم من زر "أعد المحاولة الآن").
 */
export async function retryOutboxNow(outboxId, { revive = true } = {}) {
    const job = await EmailOutbox.findById(outboxId);
    if (!job) return { found: false };
    if (job.status === "sent") return { found: true, skipped: true, outbox: job };

    // إذا كانت هناك محاولة جارية بالفعل لا نفتح قفلها
    if (
        job.lockedAt &&
        Date.now() - new Date(job.lockedAt).getTime() < LOCK_STALE_MS
    ) {
        return {
            found: true,
            skipped: true,
            reason: "in-progress",
            outbox: job,
        };
    }

    if (revive && (job.status === "failed" || job.status === "expired")) {
        const ttl = job.kind === "monthly" ? MONTHLY_TTL_MS : DAILY_TTL_MS;
        job.expiresAt = new Date(Date.now() + ttl);
        job.status = "pending";
        job.nextRetryAt = new Date();
        job.lockedAt = null;
        job.lockedBy = null;
        job.lastError = undefined;
        job.lastErrorCode = undefined;
        for (const recipient of job.recipients) {
            if (recipient.status !== "sent") {
                recipient.status = "pending";
                recipient.retryable = true;
            }
        }
        await job.save();
    }

    return { found: true, ...(await attemptDelivery(job._id)) };
}

/**
 * يعالج كل التقارير المستحقة حاليًا.
 */
export async function processDueRetries({ limit = 20 } = {}) {
    const now = new Date();

    // 1) انتهاء صلاحية التقارير القديمة
    await EmailOutbox.updateMany(
        {
            status: { $in: ["pending", "partial"] },
            expiresAt: { $lte: now },
        },
        {
            $set: {
                status: "expired",
                nextRetryAt: null,
                lastAttemptAt: now,
                lastError: "انتهت صلاحية التقرير قبل إتمام إرساله",
                lastErrorCode: "EXPIRED",
            },
        }
    ).catch(() => {});

    // 2) التقارير المستحقة (بدون قفل نشط)
    const staleBefore = new Date(Date.now() - LOCK_STALE_MS);
    const due = await EmailOutbox.find({
        status: { $in: ["pending", "partial"] },
        nextRetryAt: { $lte: now },
        $or: [
            { lockedAt: null },
            { lockedAt: { $exists: false } },
            { lockedAt: { $lt: staleBefore } },
        ],
    })
        .sort({ nextRetryAt: 1 })
        .limit(limit)
        .select("_id");

    const results = [];
    for (const job of due) {
        try {
            results.push(await attemptDelivery(job._id));
        } catch (error) {
            Logger.error("ReportDelivery: retry failed", {
                outboxId: String(job._id),
                error: error.message,
            });
        }
    }
    return results;
}

export async function getReportDeliveryStatus(organizationId) {
    const [jobs, pendingCount, lastSent, connectivity] = await Promise.all([
        EmailOutbox.find({ organization: organizationId })
            .sort({ createdAt: -1 })
            .limit(12)
            .select("-payload")
            .lean(),
        EmailOutbox.countDocuments({
            organization: organizationId,
            status: { $in: ["pending", "partial"] },
        }),
        EmailOutbox.findOne({
            organization: organizationId,
            status: "sent",
        })
            .sort({ sentAt: -1 })
            .select("kind sentAt reportKey")
            .lean(),
        checkSmtpReachable(),
    ]);

    return {
        internet: connectivity,
        pendingCount,
        lastSent,
        jobs: jobs.map((job) => ({
            _id: job._id,
            kind: job.kind,
            status: job.status,
            attempts: job.attempts,
            sentAt: job.sentAt,
            lastAttemptAt: job.lastAttemptAt,
            nextRetryAt: job.nextRetryAt,
            lastError: job.lastError,
            lastErrorCode: job.lastErrorCode,
            expiresAt: job.expiresAt,
            periodStart: job.periodStart,
            periodEnd: job.periodEnd,
            totalRecipients: job.recipients.length,
            sentRecipients: job.recipients.filter((r) => r.status === "sent")
                .length,
            failedRecipients: job.recipients.filter((r) => r.status !== "sent")
                .length,
            recipients: job.recipients.map((r) => ({
                email: r.email,
                status: r.status,
                attempts: r.attempts,
                lastError: r.lastError,
                sentAt: r.sentAt,
            })),
        })),
    };
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

let workerTimer = null;
let processing = false;

export function startReportDeliveryWorker(options = {}) {
    if (workerTimer) return workerTimer;

    const intervalMs = Math.max(
        10 * 1000,
        options.intervalMs ||
            parseInt(process.env.EMAIL_RETRY_INTERVAL_MS || "60000", 10) ||
            60000
    );

    ensureOutboxIndexes();

    const run = async () => {
        if (processing) return;
        processing = true;
        try {
            await processDueRetries();
        } catch (error) {
            Logger.error("ReportDelivery worker error", {
                error: error.message,
            });
        } finally {
            processing = false;
        }
    };

    // محاولة سريعة بعد الإقلاع (بعد 15 ثانية لترك قاعدة البيانات تستقر)
    const kickoff = setTimeout(run, 15 * 1000);
    if (kickoff.unref) kickoff.unref();

    workerTimer = setInterval(run, intervalMs);
    if (workerTimer.unref) workerTimer.unref();

    Logger.info("ReportDelivery worker started", { intervalMs });
    return workerTimer;
}

export function stopReportDeliveryWorker() {
    if (workerTimer) {
        clearInterval(workerTimer);
        workerTimer = null;
    }
}
