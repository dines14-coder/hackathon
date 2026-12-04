import { z } from "zod";
import { ASSIGNABLE_ROLES } from "../roles";
import { Role } from "../enums";
import { emailSchema } from "./auth";

/** Roles an organization admin may assign. Preserves the literal union type. */
export const assignableRoleSchema = z.enum(
  ASSIGNABLE_ROLES as unknown as readonly [Role, ...Role[]],
);

export const inviteUserSchema = z.object({
  email: emailSchema,
  role: assignableRoleSchema,
  projectIds: z.array(z.string().trim().max(64)).max(50).optional(),
});

export const updateUserRoleSchema = z.object({
  role: assignableRoleSchema,
});

export const updateUserStatusSchema = z.object({
  status: z.enum(["ACTIVE", "SUSPENDED"]),
});

export type InviteUserInput = z.infer<typeof inviteUserSchema>;
export type UpdateUserRoleInput = z.infer<typeof updateUserRoleSchema>;
