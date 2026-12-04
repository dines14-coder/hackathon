/**
 * Builds a partial-update payload with `undefined` keys removed.
 *
 * Repo `update` calls use `$set`-like semantics: a key present with
 * `undefined` would overwrite the stored value (Mongo stores `null`,
 * the fake db assigns `undefined`). PATCH inputs are partial, so keys
 * the client did not provide must simply be absent from the payload.
 */
export function omitUndefined<T extends Record<string, unknown>>(
  input: T,
): Partial<T> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}
