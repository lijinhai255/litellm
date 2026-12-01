import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";
import zh from "@/i18n/locales/zh-CN.json";
import { LOCALES, resolveLanguage } from "@/i18n/languages";

describe("integration translations", () => {
  it("provides both languages with matching interpolation fields", () => {
    expect(Object.keys(zh.integrations).sort()).toEqual(Object.keys(en.integrations).sort());
    for (const key of Object.keys(en.integrations) as (keyof typeof en.integrations)[]) {
      expect(zh.integrations[key].length).toBeGreaterThan(0);
      expect(zh.integrations[key].match(/\{\{\w+\}\}/g)).toEqual(en.integrations[key].match(/\{\{\w+\}\}/g));
    }
  });
  it("registers Chinese with the existing persisted language selector", async () => {
    expect(resolveLanguage("zh-CN", LOCALES)).toBe("zh-CN");
    const resource = await LOCALES.get("zh-CN")?.();
    expect(resource?.integrations).toEqual(zh.integrations);
  });
});
