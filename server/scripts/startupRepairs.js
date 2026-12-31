/**
 * Startup data repairs — manual maintenance command.
 *
 * Usage (from repo root):
 *   npm run repairs:check     # read-only: report what would change
 *   npm run repairs:apply     # apply the repairs
 *
 * The same repairs used to run automatically on every server boot. They are
 * now opt-in so a normal restart can never rewrite financial data.
 */
import "../config/env-loader.js";
import mongoose from "mongoose";
import connectDB from "../config/database.js";
import dualDatabaseManager from "../config/dualDatabaseManager.js";
import Logger from "../middleware/logger.js";
import {
    runStartupRepairs,
    runStartupBackfills,
} from "../utils/startupRepairs.js";

const APPLY = process.argv.includes("--apply");
const dryRun = !APPLY;

async function main() {
    Logger.info(
        APPLY
            ? "🔧 Startup repairs — APPLY mode (data will be modified)"
            : "🔍 Startup repairs — CHECK mode (read-only, no data will be modified)"
    );

    await connectDB();

    if (mongoose.connection.readyState !== 1) {
        throw new Error("Local MongoDB is not connected — aborting");
    }

    const report = await runStartupRepairs({
        dryRun,
        includeBackfills: false,
    });

    // Backfills are write-only and are skipped in CHECK mode by design.
    report.backfills = await runStartupBackfills({ dryRun });

    // BSON type audit: read-only in CHECK mode, fixes in APPLY mode.
    try {
        const { runStartupTypeAudit } = await import("../utils/startupTypeAudit.js");
        report.typeAudit = await runStartupTypeAudit({ fix: !dryRun, label: "local" });
    } catch (error) {
        report.typeAudit = { error: error.message };
        Logger.error("❌ BSON type audit failed:", error.message);
    }

    console.log("\n===== STARTUP REPAIRS REPORT =====");
    console.log(JSON.stringify(report, null, 2));
    console.log("==================================\n");

    if (dryRun) {
        Logger.info("ℹ️  CHECK mode finished. Re-run with `npm run repairs:apply` to apply changes.");
    } else {
        Logger.info("✅ APPLY mode finished.");
    }
}

main()
    .catch((error) => {
        Logger.error("❌ Startup repairs command failed:", error.message);
        process.exitCode = 1;
    })
    .finally(async () => {
        try {
            await dualDatabaseManager.closeConnections();
        } catch (error) {
            Logger.warn("Failed to close database connections:", error.message);
        }
        process.exit(process.exitCode ?? 0);
    });
