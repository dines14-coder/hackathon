import { z } from "zod";
import { ENVIRONMENT_KINDS, ROLES } from "../enums";

const kindSchema = z.enum(ENVIRONMENT_KINDS);

export const createEnvironmentSchema = z.object({
  name: z.string().trim().min(2).max(50),
  kind: kindSchema,
  baseUrl: z.string().trim().url("Enter a valid URL").max(500).optional(),
  description: z.string().trim().max(1000).optional(),
  /** Restrict this environment's restricted details to a minimum role. */
  requireRole: z.enum(ROLES).optional(),
  /** Only honored for CUSTOM environments; PRODUCTION is always production. */
  isProduction: z.boolean().optional(),
});

export const updateEnvironmentSchema = createEnvironmentSchema.partial();

export const environmentQuerySchema = z.object({
  projectId: z.string().trim().max(64).optional(),
  kind: kindSchema.optional(),
});

export type CreateEnvironmentInput = z.infer<typeof createEnvironmentSchema>;
export type UpdateEnvironmentInput = z.infer<typeof updateEnvironmentSchema>;

/** PRODUCTION environments are always production; CUSTOM may opt in. */
export function resolveIsProduction(
  kind: z.infer<typeof kindSchema>,
  isProduction?: boolean,
): boolean {
  if (kind === "PRODUCTION") return true;
  if (kind === "CUSTOM") return isProduction === true;
  return false;
}
