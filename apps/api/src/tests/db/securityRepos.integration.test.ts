/**
 * Backend-to-database integration tests — Task C, item 11.
 *
 * These tests run against a REAL local MongoDB instance through the exact
 * Mongoose models, unique indexes, and atomic update operators the
 * production server uses. They are excluded from the default unit-test run
 * (see vitest.config.ts) and execute via:
 *
 *   npm run test:integration --workspace=@premortem/api
 *
 * The suite uses a dedicated database (`premortem_integration_test`) that is
 * dropped at the start and end of each run — it never touches the
 * application database. When MongoDB is unavailable the `beforeAll` hook
 * records the failure and each test marks itself skipped at runtime via
 * `ctx.skip()` (a lazy skip evaluated AFTER the connection attempt — unlike
 * `it.skipIf`, whose condition is evaluated at collection time and would
 * suppress the hook entirely), so the suite warns and skips instead of
 * fabricating results (FINAL RULES).
 */
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SecurityFindingModel,
  SecurityNotificationModel,
} from "../../db/models";
import { createMongoDb } from "../../db/repos";
import type { Db } from "../../repos";

const MONGO_URI =
  process.env.MONGO_TEST_URI ??
  "mongodb://localhost:27017/premortem_integration_test";

type FindingInput = Parameters<Db["securityFindings"]["upsertMany"]>[0][number];
type NotificationInput = Parameters<Db["securityNotifications"]["create"]>[0];

let db: Db | undefined;
let available = false;

const tenantId = () => new mongoose.Types.ObjectId().toHexString();
const scanId = () => new mongoose.Types.ObjectId().toHexString();
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const daysAhead = (days: number) => new Date(Date.now() + days * 86_400_000);

const finding = (
  tenant: string,
  scan: string,
): Omit<FindingInput, "dedupKey"> => ({
  tenantId: tenant,
  scanId: scan,
  scanner: "SEMGREP_SAST",
  ruleId: "semgrep.unsafe-code",
  severity: "HIGH",
  repository: "acme/api",
  filePath: "src/app.ts",
  line: 10,
  message: "Unsafe pattern detected",
});

const notification = (
  tenant: string,
): Omit<NotificationInput, "dedupKey" | "recipientEmail"> => ({
  tenantId: tenant,
  eventType: "CRITICAL_FINDING",
  subject: "Critical finding detected",
  body: "A critical finding was detected in acme/api.",
});

beforeAll(async () => {
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 3000 });
    db = createMongoDb();
    available = true;
    // Clean slate: leftover state from a previous run must not leak in.
    await mongoose.connection.db?.dropDatabase();
    // Dropping the database also destroys the indexes Mongoose builds
    // asynchronously when models compile. Unique-index behaviour (finding
    // dedup, notification outbox idempotency) is exactly what this suite
    // exists to verify, so rebuild the indexes and wait for the builds.
    await Promise.all([
      SecurityFindingModel.init(),
      SecurityNotificationModel.init(),
    ]);
  } catch (err) {
    // Honest skip: without MongoDB the suite reports "skipped", never pass.
    console.warn(
      `[integration] MongoDB unavailable at ${MONGO_URI}: ${(err as Error).message} — skipping suite`,
    );
  }
}, 60_000);

afterAll(async () => {
  if (!available) return;
  await mongoose.connection.db?.dropDatabase();
  await mongoose.connection.close();
});

describe("securityFindings (live MongoDB)", () => {
  it(
    "upsertMany inserts OPEN findings and dedups on (tenantId, dedupKey)",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const scanA = scanId();
      const scanB = scanId();

      const first = await db.securityFindings.upsertMany([
        { ...finding(tenant, scanA), dedupKey: "finding-1" },
        { ...finding(tenant, scanA), dedupKey: "finding-2", severity: "MEDIUM" },
      ]);
      expect(first.created).toBe(2);
      expect(first.updated).toBe(0);
      expect(first.createdRecords).toHaveLength(2);
      for (const rec of first.createdRecords) {
        expect(rec.status).toBe("OPEN");
        expect(rec.tenantId).toBe(tenant);
      }

      // A later scan re-reporting the same finding updates instead of cloning.
      const second = await db.securityFindings.upsertMany([
        { ...finding(tenant, scanB), dedupKey: "finding-1" },
      ]);
      expect(second.created).toBe(0);
      expect(second.updated).toBe(1);
      expect(await db.securityFindings.countByTenant(tenant)).toBe(2);

      const { items } = await db.securityFindings.list(
        tenant,
        { skip: 0, limit: 10 },
        {},
      );
      expect(items).toHaveLength(2);
      const refreshed = items.find((f) => f.dedupKey === "finding-1");
      expect(refreshed?.scanId).toBe(scanB);
    },
  );

  it(
    "updateStatus sets and clears acceptedRiskExpiresAt",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const result = await db.securityFindings.upsertMany([
        { ...finding(tenant, scanId()), dedupKey: "expiry-1" },
      ]);
      const id = result.createdRecords[0]!.id;

      const deadline = daysAhead(30);
      await db.securityFindings.updateStatus(id, "WONT_FIX", deadline);
      let rec = await db.securityFindings.findById(id);
      expect(rec?.status).toBe("WONT_FIX");
      expect(rec?.acceptedRiskExpiresAt?.getTime()).toBe(deadline.getTime());

      // Leaving an accepted-risk status always clears the deadline.
      await db.securityFindings.updateStatus(id, "OPEN", null);
      rec = await db.securityFindings.findById(id);
      expect(rec?.status).toBe("OPEN");
      expect(rec?.acceptedRiskExpiresAt).toBeUndefined();
    },
  );

  it(
    "countsByTenant groups findings by severity and status",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const scan = scanId();
      await db.securityFindings.upsertMany([
        { ...finding(tenant, scan), dedupKey: "c-1" },
        { ...finding(tenant, scan), dedupKey: "c-2", severity: "CRITICAL" },
      ]);
      const counts = await db.securityFindings.countsByTenant(tenant);
      expect(counts.bySeverity.HIGH).toBe(1);
      expect(counts.bySeverity.CRITICAL).toBe(1);
      expect(counts.byStatus.OPEN).toBe(2);
    },
  );

  it(
    "listOverdueOpen returns only OPEN/CONFIRMED findings past the deadline",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const result = await db.securityFindings.upsertMany([
        { ...finding(tenant, scanId()), dedupKey: "o-1" }, // recent → not overdue
        { ...finding(tenant, scanId()), dedupKey: "o-2" }, // old OPEN → overdue
        { ...finding(tenant, scanId()), dedupKey: "o-3" }, // old but FIXED → excluded
      ]);
      const recent = result.createdRecords.find((r) => r.dedupKey === "o-1")!;
      const oldOpen = result.createdRecords.find((r) => r.dedupKey === "o-2")!;
      const oldFixed = result.createdRecords.find((r) => r.dedupKey === "o-3")!;

      await SecurityFindingModel.updateOne(
        { _id: oldOpen.id },
        { $set: { firstSeenAt: daysAgo(31) } },
      ).exec();
      await db.securityFindings.updateStatus(oldFixed.id, "FIXED");
      await SecurityFindingModel.updateOne(
        { _id: oldFixed.id },
        { $set: { firstSeenAt: daysAgo(31) } },
      ).exec();

      const overdue = await db.securityFindings.listOverdueOpen(
        tenant,
        daysAgo(30),
        10,
      );
      expect(overdue.map((f) => f.id)).toContain(oldOpen.id);
      expect(overdue.map((f) => f.id)).not.toContain(recent.id);
      expect(overdue.map((f) => f.id)).not.toContain(oldFixed.id);
    },
  );

  it(
    "listExpiredAcceptedRisks returns only accepted risks past their expiry",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const result = await db.securityFindings.upsertMany([
        { ...finding(tenant, scanId()), dedupKey: "e-1" },
        { ...finding(tenant, scanId()), dedupKey: "e-2" },
      ]);
      const expired = result.createdRecords.find((r) => r.dedupKey === "e-1")!;
      const future = result.createdRecords.find((r) => r.dedupKey === "e-2")!;

      await db.securityFindings.updateStatus(expired.id, "WONT_FIX", daysAgo(1));
      await db.securityFindings.updateStatus(
        future.id,
        "FALSE_POSITIVE",
        daysAhead(1),
      );

      const risks = await db.securityFindings.listExpiredAcceptedRisks(
        tenant,
        new Date(),
        10,
      );
      expect(risks.map((f) => f.id)).toContain(expired.id);
      expect(risks.map((f) => f.id)).not.toContain(future.id);
    },
  );

  it(
    "deleteOlderThan removes only this tenant's stale findings",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const other = tenantId();
      const mine = await db.securityFindings.upsertMany([
        { ...finding(tenant, scanId()), dedupKey: "d-1" },
        { ...finding(tenant, scanId()), dedupKey: "d-2" },
      ]);
      const theirs = await db.securityFindings.upsertMany([
        { ...finding(other, scanId()), dedupKey: "d-1" },
      ]);
      const staleMine = mine.createdRecords.find((r) => r.dedupKey === "d-1")!;
      const freshMine = mine.createdRecords.find((r) => r.dedupKey === "d-2")!;
      const staleTheirs = theirs.createdRecords[0]!;

      await SecurityFindingModel.updateOne(
        { _id: staleMine.id },
        { $set: { lastSeenAt: daysAgo(31) } },
      ).exec();
      await SecurityFindingModel.updateOne(
        { _id: staleTheirs.id },
        { $set: { lastSeenAt: daysAgo(31) } },
      ).exec();

      const removed = await db.securityFindings.deleteOlderThan(
        tenant,
        daysAgo(30),
      );
      expect(removed).toBe(1);
      expect(await db.securityFindings.findById(staleMine.id)).toBeNull();
      expect(await db.securityFindings.findById(freshMine.id)).not.toBeNull();
      // The other tenant's stale finding is untouched by the tenant-scoped purge.
      expect(await db.securityFindings.findById(staleTheirs.id)).not.toBeNull();
    },
  );

  it("list isolates findings between tenants", async (ctx) => {
    if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
    if (!db) return;
    const tenantA = tenantId();
    const tenantB = tenantId();
    await db.securityFindings.upsertMany([
      { ...finding(tenantA, scanId()), dedupKey: "iso-1" },
      { ...finding(tenantB, scanId()), dedupKey: "iso-1" },
    ]);
    const a = await db.securityFindings.list(
      tenantA,
      { skip: 0, limit: 10 },
      {},
    );
    const b = await db.securityFindings.list(
      tenantB,
      { skip: 0, limit: 10 },
      {},
    );
    expect(a.total).toBe(1);
    expect(a.items[0]?.tenantId).toBe(tenantA);
    expect(b.total).toBe(1);
    expect(b.items[0]?.tenantId).toBe(tenantB);
  });
});

describe("securityNotifications (live MongoDB)", () => {
  it(
    "create is idempotent on (tenantId, dedupKey) and starts PENDING",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const input = {
        ...notification(tenant),
        dedupKey: "n-1",
        recipientEmail: "sec@acme.io",
      };
      const first = await db.securityNotifications.create(input);
      expect(first.created).toBe(true);
      expect(first.record.status).toBe("PENDING");
      expect(first.record.attempts).toBe(0);

      const duplicate = await db.securityNotifications.create(input);
      expect(duplicate.created).toBe(false);
      expect(await db.securityNotifications.countByTenant(tenant)).toBe(1);
    },
  );

  it(
    "recordAttempt claims atomically only while PENDING",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const { record } = await db.securityNotifications.create({
        ...notification(tenant),
        dedupKey: "n-2",
        recipientEmail: "sec@acme.io",
      });

      const claimed = await db.securityNotifications.recordAttempt(record.id);
      expect(claimed?.attempts).toBe(1);

      expect(await db.securityNotifications.markSent(record.id)).toBe(true);
      // Terminal: a second claim (and a second markSent) must fail.
      expect(await db.securityNotifications.recordAttempt(record.id)).toBeNull();
      expect(await db.securityNotifications.markSent(record.id)).toBe(false);

      const fetched = await db.securityNotifications.findById(record.id);
      expect(fetched?.status).toBe("SENT");
      expect(fetched?.sentAt).toBeInstanceOf(Date);
    },
  );

  it(
    "recordError persists lastError without incrementing attempts",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const { record } = await db.securityNotifications.create({
        ...notification(tenant),
        dedupKey: "n-3",
        recipientEmail: "sec@acme.io",
      });
      await db.securityNotifications.recordAttempt(record.id);
      const errored = await db.securityNotifications.recordError(
        record.id,
        "SMTP connect timeout",
      );
      // The claim already counted the attempt — recordError must not add another.
      expect(errored?.attempts).toBe(1);
      expect(errored?.lastError).toBe("SMTP connect timeout");
    },
  );

  it("markFailed is terminal and non-repeatable", async (ctx) => {
    if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
    if (!db) return;
    const tenant = tenantId();
    const { record } = await db.securityNotifications.create({
      ...notification(tenant),
      dedupKey: "n-4",
      recipientEmail: "sec@acme.io",
    });
    expect(
      await db.securityNotifications.markFailed(record.id, "no email provider"),
    ).toBe(true);
    expect(await db.securityNotifications.markFailed(record.id, "retry")).toBe(
      false,
    );
    expect(await db.securityNotifications.markSent(record.id)).toBe(false);

    const fetched = await db.securityNotifications.findById(record.id);
    expect(fetched?.status).toBe("FAILED");
    expect(fetched?.lastError).toBe("no email provider");
  });

  it(
    "listPendingDelivery returns only stale PENDING entries",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const pending = await db.securityNotifications.create({
        ...notification(tenant),
        dedupKey: "n-5",
        recipientEmail: "sec@acme.io",
      });
      const failed = await db.securityNotifications.create({
        ...notification(tenant),
        dedupKey: "n-6",
        recipientEmail: "sec@acme.io",
      });
      await db.securityNotifications.markFailed(failed.record.id, "boom");

      const stale = await db.securityNotifications.listPendingDelivery(
        daysAhead(1),
        10,
      );
      expect(stale.map((n) => n.id)).toContain(pending.record.id);
      expect(stale.map((n) => n.id)).not.toContain(failed.record.id);

      // Fresh PENDING entries are not "stale" relative to a past cutoff.
      const none = await db.securityNotifications.listPendingDelivery(
        daysAgo(1),
        10,
      );
      expect(none.map((n) => n.id)).not.toContain(pending.record.id);
    },
  );

  it(
    "deleteOlderThan removes only terminal notifications older than the cutoff",
    async (ctx) => {
      if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
      if (!db) return;
      const tenant = tenantId();
      const other = tenantId();
      const sent = await db.securityNotifications.create({
        ...notification(tenant),
        dedupKey: "n-7",
        recipientEmail: "sec@acme.io",
      });
      const failed = await db.securityNotifications.create({
        ...notification(tenant),
        dedupKey: "n-8",
        recipientEmail: "sec@acme.io",
      });
      const pending = await db.securityNotifications.create({
        ...notification(tenant),
        dedupKey: "n-9",
        recipientEmail: "sec@acme.io",
      });
      const otherSent = await db.securityNotifications.create({
        ...notification(other),
        dedupKey: "n-7",
        recipientEmail: "sec@acme.io",
      });
      await db.securityNotifications.markSent(sent.record.id);
      await db.securityNotifications.markFailed(failed.record.id, "boom");
      await db.securityNotifications.markSent(otherSent.record.id);

      // Backdate the terminal entries past the retention cutoff. Using the
      // raw collection bypasses the Mongoose timestamps plugin, which would
      // otherwise overwrite `updatedAt` with the current time.
      const stale = daysAgo(31);
      await SecurityNotificationModel.collection.updateMany(
        {
          _id: {
            $in: [sent.record.id, failed.record.id, otherSent.record.id].map(
              (id) => new mongoose.Types.ObjectId(id),
            ),
          },
        },
        { $set: { updatedAt: stale } },
      );

      const removed = await db.securityNotifications.deleteOlderThan(
        tenant,
        daysAgo(30),
      );
      expect(removed).toBe(2);
      expect(await db.securityNotifications.findById(sent.record.id)).toBeNull();
      expect(
        await db.securityNotifications.findById(failed.record.id),
      ).toBeNull();
      // PENDING survives retention; the other tenant's entry is untouched.
      expect(
        await db.securityNotifications.findById(pending.record.id),
      ).not.toBeNull();
      expect(
        await db.securityNotifications.findById(otherSent.record.id),
      ).not.toBeNull();
    },
  );
});

describe("tenants (live MongoDB)", () => {
  it("list returns tenants for sweep iteration", async (ctx) => {
    if (!available) ctx.skip(); // lazy skip: Mongo down → skip, never "pass"
    if (!db) return;
    await db.tenants.create({ name: "Integration A", slug: "integration-a" });
    await db.tenants.create({ name: "Integration B", slug: "integration-b" });
    const page = await db.tenants.list({ skip: 0, limit: 10 });
    expect(page.total).toBeGreaterThanOrEqual(2);
    expect(page.items.map((t) => t.slug)).toEqual(
      expect.arrayContaining(["integration-a", "integration-b"]),
    );
  });
});
