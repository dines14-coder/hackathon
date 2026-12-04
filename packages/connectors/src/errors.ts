/** Connector SDK error taxonomy. Callers map these to HTTP/queue outcomes. */
export type ConnectorErrorCode =
  | "AUTH_FAILED"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "NOT_FOUND"
  | "CONFIG_INVALID"
  | "UPSTREAM_ERROR"
  | "WEBHOOK_INVALID"
  | "CAPABILITY_UNSUPPORTED"
  | "SCAN_OUTPUT_INVALID";

export class ConnectorError extends Error {
  constructor(
    readonly code: ConnectorErrorCode,
    message: string,
    readonly status?: number,
    readonly retryable = false,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ConnectorError";
  }

  static unsupported(capability: string): ConnectorError {
    return new ConnectorError(
      "CAPABILITY_UNSUPPORTED",
      `This connector does not support "${capability}"`,
    );
  }
}
