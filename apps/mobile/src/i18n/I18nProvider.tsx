import { resolveLocaleSelection } from "@t3tools/client-runtime/locales";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { getReactI18nCache, GTProvider, initializeGT, useLocale } from "gt-react-native";
import { useEffect, useMemo, type ReactNode } from "react";
import { Platform, TurboModuleRegistry, View, type TurboModule } from "react-native";

import { readBootSnapshotSync } from "../persistence/boot-snapshot";
import { mobilePreferencesAtom } from "../state/preferences";
import { FormattingLocaleContext } from "./formattingLocale";
import { ensurePluralRulesLocaleData } from "./intl-polyfills";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import { setActiveLocale } from "./messages";

// Committed catalogs, so forks and offline installs never reach GT's CDN. English is the source.
// Required on demand: Metro runs every statically imported module at startup, and only one
// locale's catalog is ever used.
const CATALOGS: Readonly<Record<string, () => unknown>> = {
  es: () => require("./translations/es.json"),
  zh: () => require("./translations/zh.json"),
  "pt-BR": () => require("./translations/pt-BR.json"),
  fr: () => require("./translations/fr.json"),
  de: () => require("./translations/de.json"),
  ja: () => require("./translations/ja.json"),
  ko: () => require("./translations/ko.json"),
  pl: () => require("./translations/pl.json"),
  ru: () => require("./translations/ru.json"),
  sv: () => require("./translations/sv.json"),
};

type TranslationCatalog = Record<string, unknown>;
type ReactFulfilledPromise<T> = Promise<T> & {
  status: "fulfilled";
  value: T;
};

/** Loads the bundled catalog and matching FormatJS plural rules synchronously. */
export function loadBundledCatalogSync(locale: string): TranslationCatalog {
  ensurePluralRulesLocaleData(locale);
  const loader = CATALOGS[locale];
  if (!loader) return {};
  const loaded = loader();
  return loaded && typeof loaded === "object" ? (loaded as TranslationCatalog) : {};
}

/**
 * Wraps a synchronously loaded catalog in a pre-fulfilled React 19 `use()` thenable whose
 * `.catch()` returns itself. gt-react-native's `loadTranslations` chains `.catch(...)` before
 * passing the promise to `use()`, which would otherwise strip the fulfilled status and force an
 * async Suspense abort on Frame 1.
 */
function fulfilledCatalogPromise(
  catalog: TranslationCatalog,
): ReactFulfilledPromise<TranslationCatalog> {
  const promise = Promise.resolve(catalog) as ReactFulfilledPromise<TranslationCatalog>;
  promise.status = "fulfilled";
  promise.value = catalog;
  promise.catch = () => promise;
  return promise;
}

const syncCatalogPromises = new Map<string, ReactFulfilledPromise<TranslationCatalog>>();

function installSynchronousCatalogLoader(): void {
  const cache = getReactI18nCache() as {
    loadTranslations?: (locale: string) => Promise<TranslationCatalog>;
    updateTranslations?: (snapshot: Record<string, TranslationCatalog>) => void;
  };
  cache.loadTranslations = (locale: string) => {
    const existing = syncCatalogPromises.get(locale);
    if (existing) return existing;
    const catalog = loadBundledCatalogSync(locale);
    if (locale !== DEFAULT_LOCALE) {
      cache.updateTranslations?.({ [locale]: catalog });
    }
    const resolved = fulfilledCatalogPromise(catalog);
    syncCatalogPromises.set(locale, resolved);
    return resolved;
  };
}

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations: async (locale: string) => loadBundledCatalogSync(locale),
  // Loaded catalogs never go stale; GT's default 60 s expiry would only reload the same file.
  cacheExpiryTime: null,
});
installSynchronousCatalogLoader();

// Read the device languages from gt-react-native's own native module: GT's getLocale() prefers
// the last locale passed to GTProvider, which it persists, so it can't express "system".
function readSystemLocales(): ReadonlyArray<string> {
  try {
    const locales =
      TurboModuleRegistry.get<{ getNativeLocales(): string[] } & TurboModule>(
        "GtReactNative",
      )?.getNativeLocales() ?? [];
    // On iOS the first entry is NSLocale.currentLocale, whose language is the app's bundle
    // localization (English only), not the user's; preferredLanguages follow it.
    return Platform.OS === "ios" ? locales.slice(1) : locales;
  } catch {
    return [];
  }
}

export function useLanguagePreference(): string {
  const preferences = useAtomValue(mobilePreferencesAtom);
  if (AsyncResult.isSuccess(preferences)) {
    return preferences.value.language ?? DEFAULT_LOCALE;
  }
  return readBootSnapshotSync()?.preferences?.language ?? DEFAULT_LOCALE;
}

/** Translates the app into the saved language; "system" follows the device. Mounted once in App. */
export function I18nProvider(props: { readonly children: ReactNode }) {
  const language = useLanguagePreference();
  const selection = useMemo(() => {
    const resolved = resolveLocaleSelection(
      language,
      readSystemLocales(),
      SUPPORTED_LOCALES,
      DEFAULT_LOCALE,
    );
    ensurePluralRulesLocaleData(resolved.catalogLocale);
    return resolved;
  }, [language]);
  return (
    <GTProvider locale={selection.catalogLocale} fallback={<View className="flex-1 bg-screen" />}>
      <ActiveLocale />
      <FormattingLocaleContext value={selection.formattingLocale}>
        {props.children}
      </FormattingLocaleContext>
    </GTProvider>
  );
}

function ActiveLocale() {
  const locale = useLocale();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- call-time m() outside React reads the committed locale, whose catalog GT has loaded
  useEffect(() => setActiveLocale(locale), [locale]);
  return null;
}
