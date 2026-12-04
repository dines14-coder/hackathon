import { z } from "zod";
import { CRITICALITIES, ROLES } from "../enums";

export const projectCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, "Use 2–20 uppercase letters, digits or dashes");

export const createProjectSchema = z.object({
  code: projectCodeSchema,
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(2000).optional(),
  appType: z.string().trim().max(60).optional(),
  department: z.string().trim().max(120).optional(),
  techStack: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  repositoryUrl: z.string().trim().url("Enter a valid repository URL").max(500).optional(),
  ownerId: z.string().trim().max(64).optional(),
  technicalOwnerId: z.string().trim().max(64).optional(),
  criticality: z.enum(CRITICALITIES).default("MEDIUM"),
});

export const updateProjectSchema = createProjectSchema.partial().omit({ code: true });

export const archiveProjectSchema = z.object({
  archived: z.boolean(),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
