import { SCAN_SEVERITIES, ScanSeverity, ScannerFinding } from "./types";
import { asString, capFindings, parseJsonObject } from "./parseCommon";

/**
 * Trivy JSON report parser (SCA filesystem scan output).
 *
 * Normalizes both vulnerability findings (package CVEs) and
 * misconfiguration findings into the shared scanner finding shape.
 */

interface TrivyVulnerability {
  VulnerabilityID?: string;
  Severity?: string;
  Title?: string;
  PkgName?: string;
  InstalledVersion?: string;
  PrimaryURL?: string;
}

interface TrivyMisconfiguration {
  ID?: string;
  Severity?: string;
  Title?: string;
  Message?: string;
}

interface TrivyResult {
  Target?: string;
  Vulnerabilities?: TrivyVulnerability[];
  Misconfigurations?: TrivyMisconfiguration[];
}

function normalizeTrivySeverity(raw: unknown): ScanSeverity {
  const upper = String(raw ?? "").toUpperCase();
  return (SCAN_SEVERITIES as readonly string[]).includes(upper)
    ? (upper as ScanSeverity)
    : "UNKNOWN";
}

export function parseTrivyFindings(text: string): {
  findings: ScannerFinding[];
  truncated: boolean;
} {
  const root = parseJsonObject(text, "Trivy") as { Results?: TrivyResult[] };
  if (!Array.isArray(root.Results)) {
    return capFindings([]);
  }

  const findings: ScannerFinding[] = [];
  for (const result of root.Results) {
    if (!result || typeof result !== "object") continue;
    const target = asString(result.Target);

    for (const vuln of result.Vulnerabilities ?? []) {
      if (!vuln || typeof vuln !== "object") continue;
      const pkg = asString(vuln.PkgName);
      const installed = asString(vuln.InstalledVersion);
      const packageNote =
        pkg && installed ? `${pkg}@${installed}` : pkg ?? installed;
      findings.push({
        ruleId: asString(vuln.VulnerabilityID) ?? "unknown-vulnerability",
        severity: normalizeTrivySeverity(vuln.Severity),
        filePath: target,
        message: [asString(vuln.Title), packageNote]
          .filter(Boolean)
          .join(" — "),
        reference: asString(vuln.PrimaryURL),
      });
    }

    for (const misconf of result.Misconfigurations ?? []) {
      if (!misconf || typeof misconf !== "object") continue;
      findings.push({
        ruleId: asString(misconf.ID) ?? "unknown-misconfiguration",
        severity: normalizeTrivySeverity(misconf.Severity),
        filePath: target,
        message: asString(misconf.Title) ?? asString(misconf.Message),
      });
    }
  }
  return capFindings(findings);
}
