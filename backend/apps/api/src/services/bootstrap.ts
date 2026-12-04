import { AppConfig } from "../config";
import { getLogger } from "../logger";
import { Db, TenantRecord } from "../repos";
import { hashPassword } from "../security/password";
import { INSTALLATION_KEY } from "./authService";

/**
 * First-startup bootstrap: creates the default tenant and — when credentials
 * are provided via ADMIN_EMAIL / ADMIN_PASSWORD — the Super Admin account.
 * The admin creation claims the one-time installation key atomically, so it
 * can never race with a self-registration. When no admin credentials are
 * configured, installation happens explicitly through /api/v1/auth/register
 * (development: ALLOW_FIRST_USER_REGISTRATION; production: BOOTSTRAP_TOKEN).
 */
export async function bootstrap(db: Db, config: AppConfig): Promise<TenantRecord> {
  let tenant = await db.tenants.findByName(config.DEFAULT_TENANT_NAME);
  if (!tenant) {
    tenant = await db.tenants.create({
      name: config.DEFAULT_TENANT_NAME,
      slug: config.DEFAULT_TENANT_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    });
    getLogger().info({ tenantId: tenant.id }, "default tenant created");
  }

  const userCount = await db.users.countDocuments();
  if (userCount > 0) return tenant;

  if (config.ADMIN_EMAIL && config.ADMIN_PASSWORD) {
    const claimed = await db.systemState.claim(
      INSTALLATION_KEY,
      new Date().toISOString(),
    );
    if (!claimed) {
      getLogger().warn(
        "installation already claimed (bootstrap admin skipped — resolve via an existing account)",
      );
      return tenant;
    }
    try {
      const passwordHash = await hashPassword(config.ADMIN_PASSWORD);
      const admin = await db.users.create({
        email: config.ADMIN_EMAIL.toLowerCase(),
        passwordHash,
        name: "Platform Administrator",
        status: "ACTIVE",
      });
      await db.memberships.create({
        userId: admin.id,
        tenantId: tenant.id,
        role: "SUPER_ADMIN",
      });
      getLogger().info(
        { email: config.ADMIN_EMAIL },
        "bootstrap Super Admin created",
      );
    } catch (err) {
      await db.systemState.release(INSTALLATION_KEY);
      throw err;
    }
  } else {
    getLogger().warn(
      "no ADMIN_EMAIL/ADMIN_PASSWORD configured and no users exist — " +
        "installation must be completed explicitly via POST /api/v1/auth/register " +
        "(development requires ALLOW_FIRST_USER_REGISTRATION=true; production requires the BOOTSTRAP_TOKEN header)",
    );
  }
  return tenant;
}
