import { getReactI18nCache } from "gt-react-native";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  TurboModuleRegistry: { get: () => null },
  View: () => null,
}));
vi.mock("../state/preferences", () => ({
  mobilePreferencesAtom: {},
}));

import { loadBundledCatalogSync } from "./I18nProvider";

describe("I18nProvider synchronous bundled catalog loader", () => {
  it("resolves English and bundled locale catalogs synchronously as fulfilled React thenables", () => {
    const cache = getReactI18nCache() as unknown as {
      loadTranslations: (locale: string) => Promise<Record<string, unknown>> & {
        status?: string;
        value?: Record<string, unknown>;
      };
    };

    const enPromise = cache.loadTranslations("en");
    expect(enPromise.status).toBe("fulfilled");
    expect(enPromise.value).toEqual({});
    // Chaining .catch() (as gt-react-native's loadTranslations wrapper does) keeps fulfilled status.
    const enChained = enPromise.catch(() => ({})) as typeof enPromise;
    expect(enChained.status).toBe("fulfilled");
    expect(enChained.value).toEqual({});

    const esPromise = cache.loadTranslations("es");
    expect(esPromise.status).toBe("fulfilled");
    expect(esPromise.value).toBeDefined();
    expect(Object.keys(esPromise.value ?? {}).length).toBeGreaterThan(0);
    expect(loadBundledCatalogSync("es")).toEqual(esPromise.value);
  });
});
