import { ScannerFinding } from "./types";
import { asNumber, asString, capFindings, parseJsonObject } from "./parseCommon";

/**
 * Gitleaks JSON report parser (secret scan output).
 *
 * SECURITY-CRITICAL: the raw matched secret text (`Match`/`Secret` fields)
 * MUST never leave this parser. Evidence is replaced with a redaction
 * notice describing the rule that fired — the secret itself is discarded.
 */

interface GitleaksFinding {
  Description?: string;
  RuleID?: string;
  File?: string;
  StartLine?: number;
  EndLine?: number;
  Commit?: string;
  Entropy?: number;
  /** Raw matched secret — intentionally ignored (never read into state). */
  Match?: string;
  Secret?: string;
}

/** Secrets default to HIGH severity: any leaked credential is serious. */
const GITLEAKS_SEVERITY = "HIGH" as const;

export function parseGitleaksFindings(text: string): {
  findings: ScannerFinding[];
  truncated: boolean;
} {
  const root = parseJsonObject(text, "Gitleaks");
  if (!Array.isArray(root)) {
    return capFindings([]);
  }

  const findings: ScannerFinding[] = [];
  for (const raw of root) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as GitleaksFinding;
    const ruleId = asString(entry.RuleID) ?? "unknown-rule";
    const entropy = asNumber(entry.Entropy);
    const entropyNote = entropy !== undefined ? `, entropy ${entropy}` : "";
    findings.push({
      ruleId,
      severity: GITLEAKS_SEVERITY,
      filePath: asString(entry.File),
      line: asNumber(entry.StartLine),
      message:
        asString(entry.Description) ??
        `Secret match detected by rule ${ruleId}`,
      // The matched secret is NEVER retained — only a redaction notice.
      evidence: `secret match redacted by scanner adapter (rule ${ruleId}${entropyNote})`,
      commitSha: asString(entry.Commit),
    });
  }
  return capFindings(findings);
}
