import { ConnectorError } from "../errors";
import { ScanSeverity, ScannerFinding } from "./types";
import { asNumber, asString, capFindings, parseJsonObject, truncateEvidence } from "./parseCommon";

/**
 * SARIF 2.1.0 report parser (Semgrep SAST output).
 *
 * Untrusted input: only the fields we normalize are touched, evidence
 * snippets are length-capped and the findings list is capped.
 */

interface SarifRegion {
  startLine?: number;
  snippet?: { text?: string };
}

interface SarifLocation {
  physicalLocation?: {
    artifactLocation?: { uri?: string };
    region?: SarifRegion;
  };
}

interface SarifResult {
  ruleId?: string;
  ruleIndex?: number;
  level?: string;
  message?: { text?: string };
  locations?: SarifLocation[];
}

interface SarifRun {
  results?: SarifResult[];
  tool?: { driver?: { rules?: { id?: string; helpUri?: string }[] } };
}

const SARIF_LEVEL_TO_SEVERITY: Record<string, ScanSeverity> = {
  error: "HIGH",
  warning: "MEDIUM",
  note: "LOW",
  none: "INFO",
};

export function parseSarifFindings(text: string): {
  findings: ScannerFinding[];
  truncated: boolean;
} {
  const root = parseJsonObject(text, "Semgrep") as {
    runs?: SarifRun[];
    version?: unknown;
  };
  if (!Array.isArray(root.runs) || root.runs.length === 0) {
    throw new ConnectorError(
      "SCAN_OUTPUT_INVALID",
      "Semgrep SARIF report has no runs[] array",
    );
  }

  const findings: ScannerFinding[] = [];
  for (const run of root.runs) {
    const rules = run?.tool?.driver?.rules ?? [];
    for (const result of run.results ?? []) {
      if (!result || typeof result !== "object") continue;
      const ruleId =
        asString(result.ruleId) ??
        (typeof result.ruleIndex === "number" ? rules[result.ruleIndex]?.id : undefined) ??
        "unknown-rule";
      const severity =
        SARIF_LEVEL_TO_SEVERITY[String(result.level ?? "")] ?? "UNKNOWN";
      const location = (result.locations ?? []).find(
        (l) => l?.physicalLocation,
      );
      const region = location?.physicalLocation?.region;
      findings.push({
        ruleId,
        severity,
        filePath: asString(
          location?.physicalLocation?.artifactLocation?.uri,
        ),
        line: asNumber(region?.startLine),
        message: asString(result.message?.text),
        evidence: region?.snippet?.text
          ? truncateEvidence(region.snippet.text)
          : undefined,
      });
    }
  }
  return capFindings(findings);
}
