import pino from "pino";

let logger: pino.Logger;

export function createLogger(level: string = "info"): pino.Logger {
  logger = pino({
    level,
    base: { service: "premortem-worker" },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
  return logger;
}

/** Returns the process-wide logger. */
export function getLogger(): pino.Logger {
  if (!logger) logger = pino({ level: "info" });
  return logger;
}
