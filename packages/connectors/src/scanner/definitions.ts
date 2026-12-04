import { ConnectorCapability, PipelineStageType } from "@premortem/shared";
import { ScannerKind } from "./types";

/**
 * Scanner catalog of the Security Command Center (spec §13).
 *
 * Scanners are NOT Integration Hub connectors: they carry no credentials and
 * never make tenant HTTP calls, so they are deliberately kept OUT of the
 * marketplace catalog. This separate registry is the source of truth for
 * scan orchestration (which scanners exist, which pipeline stage each one
 * backs, and how its report must be parsed).
 */
export interface ScannerDefinition {
  /** Stable identifier, e.g. "semgrep-sast". */
  id: string;
  name: string;
  kind: ScannerKind;
  category: "SECURITY_SCANNING";
  version: string;
  description: string;
  /** Pipeline stage type this scanner backs (B5 activation mapping). */
  stageType: PipelineStageType;
  reportFormat: "SARIF" | "JSON";
  /** CLI binary expected on the scan worker's PATH. */
  cliBinary: string;
  capabilities: ConnectorCapability[];
}

export const SCANNER_DEFINITIONS: Record<ScannerKind, ScannerDefinition> = {
  SEMGREP_SAST: {
    id: "semgrep-sast",
    name: "Semgrep SAST",
    kind: "SEMGREP_SAST",
    category: "SECURITY_SCANNING",
    version: "1.0",
    description:
      "Static application security testing via Semgrep. Emits SARIF 2.1.0 JSON.",
    stageType: "SAST_SCAN",
    reportFormat: "SARIF",
    cliBinary: "semgrep",
    capabilities: ["security.scans.run", "security.findings.read"],
  },
  TRIVY: {
    id: "trivy",
    name: "Trivy",
    kind: "TRIVY",
    category: "SECURITY_SCANNING",
    version: "1.0",
    description:
      "Software composition analysis (vulnerabilities + misconfigurations) via Trivy filesystem scans.",
    stageType: "SCA_SCAN",
    reportFormat: "JSON",
    cliBinary: "trivy",
    capabilities: ["security.scans.run", "security.findings.read"],
  },
  GITLEAKS: {
    id: "gitleaks",
    name: "Gitleaks",
    kind: "GITLEAKS",
    category: "SECURITY_SCANNING",
    version: "1.0",
    description:
      "Secret detection in source history and working tree via Gitleaks. Matched secret text is redacted by the adapter.",
    stageType: "SECRET_SCAN",
    reportFormat: "JSON",
    cliBinary: "gitleaks",
    capabilities: ["security.scans.run", "security.findings.read"],
  },
};

export class ScannerRegistry {
  private readonly definitions = new Map<string, ScannerDefinition>();

  register(definition: ScannerDefinition): void {
    if (this.definitions.has(definition.id)) {
      throw new Error(`Scanner id already registered: ${definition.id}`);
    }
    this.definitions.set(definition.id, definition);
  }

  get(id: string): ScannerDefinition | undefined {
    return this.definitions.get(id);
  }

  getByKind(kind: ScannerKind): ScannerDefinition {
    const found = this.list().find((d) => d.kind === kind);
    if (!found) throw new Error(`Scanner kind not registered: ${kind}`);
    return found;
  }

  list(): ScannerDefinition[] {
    return [...this.definitions.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }

  listByStageType(stageType: PipelineStageType): ScannerDefinition[] {
    return this.list().filter((d) => d.stageType === stageType);
  }
}

/** Built-in scanner registry — populated at boot, read-only thereafter. */
export const scannerRegistry = new ScannerRegistry();

scannerRegistry.register(SCANNER_DEFINITIONS.SEMGREP_SAST);
scannerRegistry.register(SCANNER_DEFINITIONS.TRIVY);
scannerRegistry.register(SCANNER_DEFINITIONS.GITLEAKS);
