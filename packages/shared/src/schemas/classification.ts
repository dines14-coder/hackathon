import { z } from "zod";
import { DATA_CLASSIFICATIONS, PROVIDER_MODES } from "../enums";

export const classificationRuleSchema = z.object({
  level: z.enum(DATA_CLASSIFICATIONS),
  defaultProviderMode: z.enum(PROVIDER_MODES),
  allowedProviderModes: z.array(z.enum(PROVIDER_MODES)).min(1),
  allowRawTransfer: z.boolean(),
});

export const updateClassificationPolicySchema = z.object({
  rules: z.array(classificationRuleSchema).min(1).max(4),
});

export type UpdateClassificationPolicyInput = z.infer<
  typeof updateClassificationPolicySchema
>;
