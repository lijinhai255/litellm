export interface IntegrationKey {
  readonly token: string;
  readonly key_alias: string;
  readonly models: readonly string[];
  readonly team_models?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>> | null;
  readonly blocked?: boolean | null;
  readonly expires?: string | null;
}

export interface IntegrationSettings {
  readonly application: string;
  readonly environment: string;
  readonly defaultModel: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const concrete = (model: string): boolean =>
  !/[?*]/.test(model) && model !== "all-proxy-models" && model !== "all-team-models";

export const integrationModels = (key: IntegrationKey, modelNames?: ReadonlySet<string>): readonly string[] =>
  key.models.filter((model) => concrete(model) && (modelNames === undefined || modelNames.has(model)));

export function integrationFromKey(key: IntegrationKey, modelNames?: ReadonlySet<string>): IntegrationSettings {
  const models = integrationModels(key, modelNames);
  const inferredDefault = models.length === 1 ? models[0] : "";
  return {
    application: text(key.metadata?.application),
    environment: text(key.metadata?.purpose),
    defaultModel: typeof key.metadata?.default_model === "string" ? text(key.metadata.default_model) : inferredDefault,
  };
}

export function buildIntegrationUpdate(
  key: IntegrationKey,
  settings: IntegrationSettings,
  modelNames?: ReadonlySet<string>,
) {
  const values = Object.values(settings);
  if (values.some((value) => value.length > 200 || /[\r\n\0]/.test(value))) return null;
  if (!settings.application.trim()) return null;
  const models = integrationModels(key, modelNames);
  if (settings.defaultModel && !models.includes(settings.defaultModel)) return null;
  return {
    key: key.token,
    metadata: {
      ...key.metadata,
      application: settings.application.trim(),
      purpose: settings.environment.trim(),
      default_model: settings.defaultModel,
    },
  };
}

export function integrationSnippet(base: string, model: string): string {
  const url = base.replace(/\/+$/, "") + "/v1";
  return `import os\nfrom openai import OpenAI\n\nclient = OpenAI(\n    base_url=${JSON.stringify(url)},\n    api_key=os.environ["PROJECT_API_KEY"],\n)\n\nresponse = client.chat.completions.create(\n    model=${JSON.stringify(model)},\n    messages=[{"role": "user", "content": "Hello"}],\n)\nprint(response.choices[0].message.content)`;
}

export function matchesIntegration(key: IntegrationKey, search: string): boolean {
  const settings = integrationFromKey(key);
  return [settings.application, settings.environment, key.key_alias, ...key.models]
    .join(" ")
    .toLocaleLowerCase()
    .includes(search.trim().toLocaleLowerCase());
}

export function keyStatus(key: IntegrationKey, now: number): "blocked" | "expired" | "active" {
  if (key.blocked) return "blocked";
  if (key.expires && new Date(key.expires).getTime() <= now) return "expired";
  return "active";
}
