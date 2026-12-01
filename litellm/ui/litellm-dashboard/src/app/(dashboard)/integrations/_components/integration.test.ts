import { describe, expect, it } from "vitest";
import {
  buildIntegrationUpdate,
  integrationFromKey,
  integrationSnippet,
  matchesIntegration,
  keyStatus,
} from "./integration";

const key = {
  token: "hashed-key-id",
  key_alias: "example-production",
  models: ["model-a"],
  team_models: [],
  metadata: { application: "Example", purpose: "production", migration_reference: 42 },
  blocked: false,
  expires: null,
};

describe("project integration", () => {
  it("reads existing application metadata and derives a default only for one concrete model", () => {
    expect(integrationFromKey(key)).toEqual({
      application: "Example",
      environment: "production",
      defaultModel: "model-a",
    });
    expect(integrationFromKey({ ...key, models: [] }).defaultModel).toBe("");
    expect(integrationFromKey({ ...key, models: ["group-*"] }).defaultModel).toBe("");
  });
  it("does not use inherited permissions or named access groups as model identifiers", () => {
    expect(integrationFromKey({ ...key, models: ["all-team-models"] }).defaultModel).toBe("");
    expect(integrationFromKey({ ...key, models: ["model-group"] }, new Set(["model-a"])).defaultModel).toBe("");
  });
  it("preserves an explicitly cleared default after reloading the saved metadata", () => {
    const updated = buildIntegrationUpdate(key, {
      application: "Example",
      environment: "production",
      defaultModel: "",
    });
    expect(updated).not.toBeNull();
    expect(integrationFromKey({ ...key, metadata: updated!.metadata }, new Set(["model-a"])).defaultModel).toBe("");
  });
  it("keeps unrelated metadata and leaves gateway permissions and budgets untouched", () => {
    const result = buildIntegrationUpdate(key, {
      application: "Updated",
      environment: "staging",
      defaultModel: "model-a",
    });
    expect(result).toEqual({
      key: key.token,
      metadata: {
        ...key.metadata,
        application: "Updated",
        purpose: "staging",
        default_model: "model-a",
      },
    });
    expect(key.metadata.application).toBe("Example");
  });
  it("refuses a default outside a concrete key model list", () => {
    expect(
      buildIntegrationUpdate(key, { application: "Example", environment: "production", defaultModel: "other-model" }),
    ).toBeNull();
  });
  it("refuses control characters that could inject configuration lines", () => {
    expect(
      buildIntegrationUpdate(key, {
        application: "Example",
        environment: "production",
        defaultModel: "model-a\nEVIL=1",
      }),
    ).toBeNull();
  });
  it("generates a usable example without exposing a stored token or hash", () => {
    const code = integrationSnippet("https://gateway.example", "model-a");
    expect(code).toContain('base_url="https://gateway.example/v1"');
    expect(code).toContain('os.environ["PROJECT_API_KEY"]');
    expect(code).not.toContain(key.token);
  });
  it("searches project, key alias, environment and model", () => {
    for (const search of ["example", "PRODUCTION", "model-a"]) expect(matchesIntegration(key, search)).toBe(true);
    expect(matchesIntegration(key, "missing")).toBe(false);
  });
  it("distinguishes revoked, expired and active keys without inferring connectivity", () => {
    const now = new Date("2026-01-02T00:00:00Z").getTime();
    expect(keyStatus(key, now)).toBe("active");
    expect(keyStatus({ ...key, expires: "2026-01-01T00:00:00Z" }, now)).toBe("expired");
    expect(keyStatus({ ...key, blocked: true }, now)).toBe("blocked");
  });
});
