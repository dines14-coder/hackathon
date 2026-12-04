import { describe, expect, it } from "vitest";
import {
  SCANNER_DEFINITIONS,
  SCAN_LIMITS,
  ConnectorError,
  parseGitleaksFindings,
  parseSarifFindings,
  parseTrivyFindings,
  scannerRegistry,
} from "../index";

describe("scanner registry (B1)", () => {
  it("registers Semgrep, Trivy and Gitleaks outside the integration catalog", () => {
    const ids = scannerRegistry.list().map((d) => d.id);
    expect(ids).toEqual(["gitleaks", "semgrep-sast", "trivy"]);
    for (const def of scannerRegistry.list()) {
      expect(def.category).toBe("SECURITY_SCANNING");
      expect(def.capabilities).toContain("security.scans.run");
      expect(def.capabilities).toContain("security.findings.read");
    }
  });

  it("maps each scanner to exactly one pipeline stage type", () => {
    expect(scannerRegistry.listByStageType("SAST_SCAN").map((d) => d.id)).toEqual([
      "semgrep-sast",
    ]);
    expect(scannerRegistry.listByStageType("SCA_SCAN").map((d) => d.id)).toEqual([
      "trivy",
    ]);
    expect(scannerRegistry.listByStageType("SECRET_SCAN").map((d) => d.id)).toEqual([
      "gitleaks",
    ]);
    expect(scannerRegistry.getByKind("SEMGREP_SAST")).toBe(
      SCANNER_DEFINITIONS.SEMGREP_SAST,
    );
    expect(scannerRegistry.get("gitleaks")?.cliBinary).toBe("gitleaks");
  });

  it("rejects duplicate scanner registration", () => {
    expect(() => scannerRegistry.register(SCANNER_DEFINITIONS.TRIVY)).toThrow(
      /already registered/,
    );
  });
});

describe("SARIF parser (Semgrep SAST)", () => {
  const sarif = JSON.stringify({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { rules: [{ id: "legacy-rule" }] } },
        results: [
          {
            ruleId: "semgrep.detect-js-sql-injection",
            level: "error",
            message: { text: "Unsafe SQL string concatenation" },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: "src/db.ts" },
                  region: {
                    startLine: 42,
                    snippet: { text: `query("SELECT * FROM t WHERE id=" + id)` },
                  },
                },
              },
            ],
          },
          {
            ruleIndex: 0,
            level: "warning",
            message: { text: "Legacy finding" },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: "legacy/file.js" },
                  region: { startLine: 7 },
                },
              },
            ],
          },
          {
            ruleId: "x",
            level: "note",
            message: {},
            locations: [],
          },
        ],
      },
    ],
  });

  it("normalizes SARIF results into scanner findings", () => {
    const { findings, truncated } = parseSarifFindings(sarif);
    expect(truncated).toBe(false);
    expect(findings).toHaveLength(3);
    expect(findings[0]).toEqual({
      ruleId: "semgrep.detect-js-sql-injection",
      severity: "HIGH",
      filePath: "src/db.ts",
      line: 42,
      message: "Unsafe SQL string concatenation",
      evidence: `query("SELECT * FROM t WHERE id=" + id)`,
    });
    // ruleIndex fallback resolves the rule id from the driver rules table.
    expect(findings[1].ruleId).toBe("legacy-rule");
    expect(findings[1].severity).toBe("MEDIUM");
    // note → LOW, missing locations tolerated.
    expect(findings[2].severity).toBe("LOW");
    expect(findings[2].filePath).toBeUndefined();
  });

  it("rejects malformed JSON and reports without runs[]", () => {
    expect(() => parseSarifFindings("{not json")).toThrowError(ConnectorError);
    try {
      parseSarifFindings("{not json");
    } catch (err) {
      expect((err as ConnectorError).code).toBe("SCAN_OUTPUT_INVALID");
    }
    expect(() => parseSarifFindings(JSON.stringify({ version: "2.1.0" }))).toThrow(
      /no runs/,
    );
  });

  it("caps the findings list", () => {
    const results = Array.from({ length: SCAN_LIMITS.MAX_FINDINGS + 5 }, (_, i) => ({
      ruleId: `rule-${i}`,
      level: "error",
    }));
    const { findings, truncated } = parseSarifFindings(
      JSON.stringify({ runs: [{ results }] }),
    );
    expect(truncated).toBe(true);
    expect(findings).toHaveLength(SCAN_LIMITS.MAX_FINDINGS);
  });
});

describe("Trivy JSON parser (SCA)", () => {
  const trivy = JSON.stringify({
    Results: [
      {
        Target: "package-lock.json",
        Vulnerabilities: [
          {
            VulnerabilityID: "CVE-2024-1234",
            Severity: "CRITICAL",
            Title: "Prototype pollution in lodash",
            PkgName: "lodash",
            InstalledVersion: "4.17.20",
            PrimaryURL: "https://avd.aquasec.com/nvd/cve-2024-1234",
          },
        ],
        Misconfigurations: [
          {
            ID: "AVD-DS-0002",
            Severity: "LOW",
            Title: "Default port exposed",
            Message: "Container exposes port 22",
          },
        ],
      },
      { Target: "Dockerfile" },
    ],
  });

  it("normalizes vulnerabilities and misconfigurations", () => {
    const { findings, truncated } = parseTrivyFindings(trivy);
    expect(truncated).toBe(false);
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({
      ruleId: "CVE-2024-1234",
      severity: "CRITICAL",
      filePath: "package-lock.json",
      reference: "https://avd.aquasec.com/nvd/cve-2024-1234",
    });
    expect(findings[0].message).toContain("lodash@4.17.20");
    expect(findings[1]).toMatchObject({
      ruleId: "AVD-DS-0002",
      severity: "LOW",
      filePath: "package-lock.json",
    });
  });

  it("maps unrecognized severities to UNKNOWN and tolerates empty reports", () => {
    const odd = parseTrivyFindings(
      JSON.stringify({
        Results: [
          {
            Vulnerabilities: [
              { VulnerabilityID: "X-1", Severity: "catastrophic" },
            ],
          },
        ],
      }),
    );
    expect(odd.findings[0].severity).toBe("UNKNOWN");
    const empty = parseTrivyFindings(JSON.stringify({ Results: [] }));
    expect(empty.findings).toEqual([]);
    expect(empty.truncated).toBe(false);
  });
});

describe("Gitleaks JSON parser (secret scan)", () => {
  const FAKE_SECRET = "AKIAFAKEFAKEFAKEKEY123";
  const gitleaks = JSON.stringify([
    {
      Description: "AWS Access Key",
      RuleID: "aws-access-key",
      File: "infra/terraform.tfvars",
      StartLine: 3,
      EndLine: 3,
      Commit: "a1b2c3d4",
      Entropy: 4.2,
      Match: `aws_access_key = "${FAKE_SECRET}"`,
      Secret: FAKE_SECRET,
    },
  ]);

  it("redacts matched secret text from every normalized field", () => {
    const { findings } = parseGitleaksFindings(gitleaks);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      ruleId: "aws-access-key",
      severity: "HIGH",
      filePath: "infra/terraform.tfvars",
      line: 3,
      commitSha: "a1b2c3d4",
    });
    expect(findings[0].evidence).toContain("redacted");
    expect(findings[0].evidence).toContain("aws-access-key");
    const serialized = JSON.stringify(findings);
    expect(serialized).not.toContain(FAKE_SECRET);
    expect(serialized).not.toContain("aws_access_key");
  });

  it("tolerates non-array roots and missing rule ids", () => {
    const empty = parseGitleaksFindings(JSON.stringify({ results: [] }));
    expect(empty.findings).toEqual([]);
    const noRule = parseGitleaksFindings(
      JSON.stringify([{ Description: "something", File: "x.txt" }]),
    );
    expect(noRule.findings[0].ruleId).toBe("unknown-rule");
    expect(noRule.findings[0].severity).toBe("HIGH");
  });
});
