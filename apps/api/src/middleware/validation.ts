import { NextFunction, Request, Response } from "express";
import { ZodTypeAny } from "zod";
import { ApiError } from "../errors";

export type RequestSource = "body" | "query" | "params";

/**
 * Validates a request part against a Zod schema. The parsed (and coerced)
 * value replaces the raw value so route handlers can trust the types.
 */
export function validate(schema: ZodTypeAny, source: RequestSource) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      next(
        ApiError.badRequest("Request validation failed", {
          source,
          issues: result.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        }),
      );
      return;
    }
    req[source] = result.data;
    next();
  };
}
