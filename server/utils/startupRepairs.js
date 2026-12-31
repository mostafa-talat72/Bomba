import Logger from "../middleware/logger.js";
import User from "../models/User.js";
import Bill from "../models/Bill.js";
import { fixAllTableStatuses } from "./tableUtils.js";
import { healDuplicatePayments } from "./duplicatePaymentHeal.js";
import { runBillOrdersAutoRepair } from "./billOrdersRepair.js";
import { backfillFulfillmentType } from "./backfillFulfillment.js";
import { backfillOwnerAndCostOrg, backfillPermissionSanitize } from "./backfillOwnerCostOrg.js";

/**
 * Startup data repairs.
 *
 * Historically these repairs ran on every boot and silently modified live
 * financial / table / permission data. That is dangerous for a production POS:
 * a single faulty deploy could rewrite paid bills.
 *
 * They are now opt-in:
 *   - set MTE_RUN_STARTUP_REPAIRS=1 to restore the old boot behavior, or
 *   - run `npm run repairs:check` (read-only) / `npm run repairs:apply`.
 */
export const STARTUP_REPAIRS_ENV = "MTE_RUN_STARTUP_REPAIRS";

export function startupRepairsEnabled() {
    const value = String(process.env[STARTUP_REPAIRS_ENV] || "").trim().toLowerCase();
    return value === "1" || value === "true" || value === "yes";
}

function createReport(dryRun) {
    return {
        dryRun,
        startedAt: new Date().toISOString(),
        steps: [],
    };
}

async function runStep(report, name, fn) {
    const startedAt = Date.now();
    try {
        const result = await fn();
        report.steps.push({
            name,
            ok: true,
            dryRun: report.dryRun,
            durationMs: Date.now() - startedAt,
            result,
        });
        return result;
    } catch (error) {
        Logger.error(`❌ Startup repair '${name}' failed:`, error.message);
        report.steps.push({
            name,
            ok: false,
            dryRun: report.dryRun,
            durationMs: Date.now() - startedAt,
            error: error.message,
        });
        return null;
    }
}

// أي مستخدم يملك cafe أو billing يحصل على tables (الصفحة الموحدة).
async function migrateTablesPermission({ dryRun }) {
    const filter = {
        $and: [
            { permissions: { $in: ["cafe", "billing"] } },
            { permissions: { $ne: "tables" } },
        ],
    };

    if (dryRun) {
        return { usersToMigrate: await User.countDocuments(filter), modified: 0 };
    }

    const result = await User.updateMany(filter, { $addToSet: { permissions: "tables" } });
    return { modified: result.modifiedCount ?? 0 };
}

// فواتير مدفوعة قيمها غير متسقة (paid ≠ total أو remaining > 0).
async function repairPaidBills({ dryRun }) {
    const paidBills = await Bill.find({ status: "paid" })
        .select("billNumber paid total remaining")
        .lean();

    const targets = paidBills.filter((bill) => {
        const paid = Number(bill.paid || 0);
        const total = Number(bill.total || 0);
        const remaining = Number(bill.remaining || 0);
        return Math.abs(paid - total) > 0.01 || remaining > 0.01;
    });

    if (!dryRun) {
        for (const bill of targets) {
            await Bill.updateOne(
                { _id: bill._id },
                { $set: { paid: bill.total, remaining: 0 } }
            );
        }
    }

    return {
        scanned: paidBills.length,
        wouldFix: targets.length,
        fixed: dryRun ? 0 : targets.length,
        samples: targets.slice(0, 10).map((bill) => bill.billNumber || String(bill._id)),
    };
}

/**
 * Run all data repairs.
 *
 * @param {Object} options
 * @param {boolean} options.dryRun - report only, never write
 * @param {boolean} options.includeBackfills - also run one-time backfills (skipped in dry-run)
 * @returns {Promise<Object>} report
 */
export async function runStartupRepairs({ dryRun = false, includeBackfills = false } = {}) {
    const report = createReport(dryRun);
    Logger.info(`🔧 Startup data repairs: ${dryRun ? "CHECK (read-only)" : "APPLY"}`);

    await runStep(report, "users:tables-permission-migration", () => migrateTablesPermission({ dryRun }));
    await runStep(report, "bills:paid-amount-consistency", () => repairPaidBills({ dryRun }));
    await runStep(report, "tables:status-consistency", () => fixAllTableStatuses({ logResults: true, dryRun }));
    await runStep(report, "payments:duplicate-heal", () => healDuplicatePayments({ dryRun }));
    await runStep(report, "bills:orders-linkage-normalization", () => runBillOrdersAutoRepair({ silent: false, dryRun }));

    if (includeBackfills) {
        await runStep(report, "backfills", () => runStartupBackfills({ dryRun }));
    }

    report.finishedAt = new Date().toISOString();
    return report;
}

/**
 * One-time backfills (each one guarded by a marker in migrationFlags).
 * They are intentionally NOT executed in dry-run mode because they only
 * exist as write operations.
 */
export async function runStartupBackfills({ dryRun = false } = {}) {
    if (dryRun) {
        return {
            skipped: true,
            reason: "Backfills are write-only; re-run with --apply to execute them.",
        };
    }

    const results = {};
    const jobs = [
        ["fulfillmentType", backfillFulfillmentType],
        ["ownerAndCostOrg", backfillOwnerAndCostOrg],
        ["permissionSanitize", backfillPermissionSanitize],
    ];

    for (const [name, job] of jobs) {
        try {
            await job();
            results[name] = { ok: true };
        } catch (error) {
            results[name] = { ok: false, error: error.message };
            Logger.error(`❌ Startup backfill '${name}' failed:`, error.message);
        }
    }

    return results;
}
