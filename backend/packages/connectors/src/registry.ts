import { ConnectorCatalogEntryDTO, ConnectorCategory } from "@premortem/shared";
import { ConnectorDefinition } from "./types";

/**
 * Registry of connector definitions available in the Integration Hub.
 * Providers register at boot; the marketplace UI and API read the catalog
 * from here. Registry entries carry no credentials — only shapes.
 */
export class ConnectorRegistry {
  private readonly definitions = new Map<string, ConnectorDefinition>();

  register(definition: ConnectorDefinition): void {
    if (this.definitions.has(definition.id)) {
      throw new Error(`Connector id already registered: ${definition.id}`);
    }
    this.definitions.set(definition.id, definition);
  }

  get(id: string): ConnectorDefinition | undefined {
    return this.definitions.get(id);
  }

  list(): ConnectorDefinition[] {
    return [...this.definitions.values()].sort((a, b) =>
      `${a.category}:${a.name}`.localeCompare(`${b.category}:${b.name}`),
    );
  }

  listByCategory(category: ConnectorCategory): ConnectorDefinition[] {
    return this.list().filter((d) => d.category === category);
  }

  /** Marketplace catalog DTO — safe to expose to the web client. */
  catalog(): ConnectorCatalogEntryDTO[] {
    return this.list().map((d) => ({
      id: d.id,
      name: d.name,
      category: d.category,
      version: d.version,
      description: d.description,
      capabilities: d.capabilities,
      configFields: d.configFields.map((f) => ({
        key: f.key,
        label: f.label,
        type: f.type,
        required: f.required ?? false,
        placeholder: f.placeholder,
        options: f.options,
        help: f.help,
        secret: false,
      })),
      credentialFields: d.credentialFields.map((f) => ({
        key: f.key,
        label: f.label,
        required: f.required ?? false,
        help: f.help,
      })),
    }));
  }
}
