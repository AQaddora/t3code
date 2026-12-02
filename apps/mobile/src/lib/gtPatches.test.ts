import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const MOBILE_ROOT = NodeURL.fileURLToPath(new URL("../../", import.meta.url));

function runMobileNode(script: string): string {
  return NodeChildProcess.execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: MOBILE_ROOT,
    encoding: "utf8",
  }).trim();
}

describe("gt-i18n, @generaltranslation/format, gt-react-native, react-core, and uniwind patches", () => {
  it("caches encodeMsg/decodeOptions, fast-rejects non-JSON tails, and fast-paths simple ICU vars", () => {
    const raw = runMobileNode(`
      import { createRequire } from "node:module";
      const mobileReq = createRequire(process.cwd() + "/package.json");
      const gtReq = createRequire(mobileReq.resolve("gt-react-native/package.json"));
      const { msg, decodeOptions, gtFallback } = gtReq("gt-i18n");

      const encoded = msg("Grove", { $context: "color theme name" });
      const first = decodeOptions(encoded);
      const second = decodeOptions(encoded);

      // Uncached externally constructed encoded string still decodes and caches.
      const external = "Hello:" + Buffer.from(JSON.stringify({ $_hash: "abc", $_source: "Hello" })).toString("base64");
      const ext1 = decodeOptions(external);
      const ext2 = decodeOptions(external);

      console.log(JSON.stringify({
        sameRefFromEncodeMsg: first === second && first.$_source === "Grove" && first.$context === "color theme name",
        sameRefExternal: ext1 === ext2 && ext1.$_hash === "abc",
        rejectsTime: decodeOptions("12:30"),
        rejectsUrl: decodeOptions("https://example.com"),
        rejectsNoColon: decodeOptions("plain"),
        plain: gtFallback("Settings"),
        simpleVar: gtFallback("Hello {name}, PR #{num}", { name: "Theo", num: 42 }),
        apostropheVar: gtFallback("Can't open {file}", { file: "app.ts" }),
        nullVar: gtFallback("Value: {v}", { v: null }),
        plural: gtFallback("{n, plural, one {# thread} other {# threads}}", { n: 2 }),
        escapedQuote: gtFallback("Literal '{name}'", { name: "x" }),
        doubleQuote: gtFallback("It''s {name}", { name: "ready" }),
      }));
    `);

    expect(JSON.parse(raw)).toEqual({
      sameRefFromEncodeMsg: true,
      sameRefExternal: true,
      rejectsTime: null,
      rejectsUrl: null,
      rejectsNoColon: null,
      plain: "Settings",
      simpleVar: "Hello Theo, PR #42",
      apostropheVar: "Can't open app.ts",
      nullVar: "Value: ",
      plural: "2 threads",
      escapedQuote: "Literal {name}",
      doubleQuote: "It's ready",
    });
  });

  it("fast-paths LocaleConfig.requiresTranslation, _isSameDialect, and _isValidLocale without DisplayNames", () => {
    const raw = runMobileNode(`
      import { createRequire } from "node:module";
      const mobileReq = createRequire(process.cwd() + "/package.json");
      const gtReq = createRequire(mobileReq.resolve("gt-react-native/package.json"));
      const { LocaleConfig, isSameDialect, isValidLocale } = gtReq("@generaltranslation/format");

      const cfg = new LocaleConfig({
        defaultLocale: "en",
        locales: ["en", "es", "zh", "pt-BR", "fr", "de", "ja", "ko", "pl", "ru", "sv"],
        customMapping: {},
      });

      let scopeChecks = 0;
      const origCheck = cfg.isResolutionScopeCurrent.bind(cfg);
      cfg.isResolutionScopeCurrent = (scope) => {
        scopeChecks += 1;
        return origCheck(scope);
      };

      const sameLocale = cfg.requiresTranslation("en", "en");
      const es1 = cfg.requiresTranslation("es", "en");
      const es2 = cfg.requiresTranslation("es", "en");
      const es3 = cfg.requiresTranslation("es", "en");
      const invalidWithDisplayNames = isValidLocale("zz");

      // Simulate Hermes before DisplayNames polyfill is loaded.
      const SavedDisplayNames = Intl.DisplayNames;
      delete Intl.DisplayNames;
      const enWithoutDisplayNames = isValidLocale("en");
      const ptBrWithoutDisplayNames = isValidLocale("pt-BR");
      const caEsWithoutDisplayNames = isValidLocale("ca-ES");
      Intl.DisplayNames = SavedDisplayNames;

      console.log(JSON.stringify({
        sameLocale,
        es1,
        es2,
        es3,
        scopeChecks,
        sameDialectEqual: isSameDialect("en", "en"),
        sameDialectMatch: isSameDialect("en", "en-US"),
        sameDialectMismatch: isSameDialect("en-GB", "en-US"),
        invalidWithDisplayNames,
        enWithoutDisplayNames,
        ptBrWithoutDisplayNames,
        caEsWithoutDisplayNames,
      }));
    `);

    expect(JSON.parse(raw)).toEqual({
      sameLocale: false,
      es1: true,
      es2: true,
      es3: true,
      scopeChecks: 0,
      sameDialectEqual: true,
      sameDialectMatch: true,
      sameDialectMismatch: false,
      invalidWithDisplayNames: false,
      enWithoutDisplayNames: true,
      ptBrWithoutDisplayNames: true,
      caEsWithoutDisplayNames: true,
    });
  });

  it("caches region/enableI18n on NativeConditionStore and resolves defaultLocale loadTranslations synchronously", () => {
    const raw = runMobileNode(`
      import { createRequire, registerHooks } from "node:module";
      import { pathToFileURL } from "node:url";

      const require = createRequire(process.cwd() + "/package.json");
      const gtEntry = pathToFileURL(require.resolve("gt-react-native"));
      const rnMock = "data:text/javascript," + encodeURIComponent(\`
        export let getCalls = 0;
        const store = new Map();
        export const Platform = { OS: "ios" };
        export const TurboModuleRegistry = {
          getEnforcing: () => ({
            getNativeLocales: () => ["en-US"],
            nativeStoreGet: (key) => { getCalls += 1; return store.get(key) ?? null; },
            nativeStoreSet: (key, value) => { store.set(key, value); },
          }),
        };
      \`);
      const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
          return specifier === "react-native"
            ? { url: rnMock, shortCircuit: true }
            : nextResolve(specifier, context);
        },
      });
      const { initializeGT } = await import(new URL("./setup/initializeGT.js", gtEntry));
      const gtReq = createRequire(require.resolve("gt-react-native/package.json"));
      const { getReactI18nCache } = gtReq("@generaltranslation/react-core/pure");
      const { NativeConditionStore } = await import(new URL("./condition-store/NativeConditionStore.js", gtEntry));
      const { getSyncTranslations, loadTranslations } = await import(new URL("./provider/loadTranslations.js", gtEntry));
      const rn = await import(rnMock);
      hooks.deregister();

      initializeGT({
        defaultLocale: "en",
        locales: ["en", "es", "fr"],
        loadTranslations: async (locale) => (locale === "es" ? { h1: "Hola" } : {}),
      });
      const cache = getReactI18nCache();
      const origLoad = cache.loadTranslations.bind(cache);
      cache.loadTranslations = (locale) => {
        if (locale === "fr") {
          const fulfilled = Promise.resolve({ h1: "Bonjour" });
          fulfilled.status = "fulfilled";
          fulfilled.value = { h1: "Bonjour" };
          return fulfilled;
        }
        return origLoad(locale);
      };

      const store = new NativeConditionStore({ locale: "en", region: "US", enableI18n: true });
      const callsAfterInit = rn.getCalls;
      const r1 = store.getRegion();
      const e1 = store.getEnableI18n();
      store.updateRegion("GB");
      store.updateEnableI18n(false);
      const r2 = store.getRegion();
      const e2 = store.getEnableI18n();
      const callsAfterReads = rn.getCalls;

      const syncEn = getSyncTranslations("en");
      const enPromise = loadTranslations("en");
      const frPromise = loadTranslations("fr");
      const syncFrAfter = getSyncTranslations("fr");
      const syncEsBefore = getSyncTranslations("es");
      const esResolved = await loadTranslations("es");
      const syncEsAfter = getSyncTranslations("es");

      console.log(JSON.stringify({
        noExtraNativeReads: callsAfterReads === callsAfterInit,
        r1,
        e1,
        r2,
        e2,
        syncEn,
        enStatus: enPromise.status,
        enValue: enPromise.value,
        frStatus: frPromise.status,
        frValue: frPromise.value,
        syncFrAfter,
        syncEsBefore: syncEsBefore === undefined,
        esResolved,
        syncEsAfter,
      }));
    `);

    expect(JSON.parse(raw)).toEqual({
      noExtraNativeReads: true,
      r1: "US",
      e1: true,
      r2: "GB",
      e2: false,
      syncEn: {},
      enStatus: "fulfilled",
      enValue: {},
      frStatus: "fulfilled",
      frValue: { h1: "Bonjour" },
      syncFrAfter: { h1: "Bonjour" },
      syncEsBefore: true,
      esResolved: { h1: "Hola" },
      syncEsAfter: { h1: "Hola" },
    });
  });

  it("interns Uniwind ScopedVariables cache keys and caches createVarGetter color parsing", () => {
    const raw = runMobileNode(`
      import { createRequire } from "node:module";
      import path from "node:path";
      import { pathToFileURL } from "node:url";
      const mobileReq = createRequire(process.cwd() + "/package.json");
      const uniwindDir = path.dirname(mobileReq.resolve("uniwind/package.json"));
      const { buildScopedVariablesContext } = await import(
        pathToFileURL(path.join(uniwindDir, "dist/module/components/ScopedVariables/utils.js")).href
      );
      const { createVarGetter } = await import(
        pathToFileURL(path.join(uniwindDir, "dist/module/core/native/native-utils.js")).href
      );

      const parent = { scopedTheme: null, rtl: null, variables: null };
      const ctxA = buildScopedVariablesContext(parent, { "--color-a": "#ffffff", "--color-b": "#000000" });
      const ctxB = buildScopedVariablesContext(parent, { "--color-b": "#000000", "--color-a": "#ffffff" });
      const ctxC = buildScopedVariablesContext(parent, { "--color-a": "#111111" });

      const getter = createVarGetter("rgba(255, 0, 0, 0.5)");
      const numGetter = createVarGetter(16);

      console.log(JSON.stringify({
        keyA: ctxA.variables.__uniwindVariablesCacheKey,
        keyB: ctxB.variables.__uniwindVariablesCacheKey,
        keyC: ctxC.variables.__uniwindVariablesCacheKey,
        colorFirst: getter(),
        colorSecond: getter(),
        num: numGetter(),
      }));
    `);

    expect(JSON.parse(raw)).toEqual({
      keyA: "v1",
      keyB: "v1",
      keyC: "v2",
      colorFirst: "#ff000080",
      colorSecond: "#ff000080",
      num: 16,
    });
  });

  it("memoizes processedActions and actionsHash together on [actions] in @react-native-menu/menu", () => {
    const raw = runMobileNode(`
      import { createRequire, registerHooks } from "node:module";
      import path from "node:path";
      import { pathToFileURL } from "node:url";

      const mobileReq = createRequire(process.cwd() + "/package.json");
      const menuDir = path.dirname(mobileReq.resolve("@react-native-menu/menu/package.json"));
      const React = mobileReq("react");
      const { renderToStaticMarkup } = mobileReq("react-dom/server");

      const captured = [];
      let processColorCalls = 0;
      const rnMock = "data:text/javascript," + encodeURIComponent(\`
        export let colorCalls = 0;
        export const processColor = (v) => { colorCalls += 1; return v; };
        export const requireNativeComponent = () => () => null;
        export const findNodeHandle = () => null;
        export const UIManager = { getViewManagerConfig: () => ({ Commands: { show: 0 } }), dispatchViewManagerCommand: () => {} };
      \`);
      const uiMenuMock = "data:text/javascript," + encodeURIComponent(\`
        export const seen = [];
        export default function UIMenuView(props) {
          seen.push({ actions: props.actions, hash: props.actionsHash });
          return null;
        }
      \`);

      const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "react-native") return { url: rnMock, shortCircuit: true };
          if (specifier === "./UIMenuView" && context.parentURL?.includes("@react-native-menu")) {
            return { url: uiMenuMock, shortCircuit: true };
          }
          if (specifier === "./utils" && context.parentURL?.includes("@react-native-menu")) {
            return nextResolve("./utils.js", context);
          }
          return nextResolve(specifier, context);
        },
      });
      const { MenuView } = await import(pathToFileURL(path.join(menuDir, "lib/module/index.js")).href);
      const uiMod = await import(uiMenuMock);
      const rnMod = await import(rnMock);
      hooks.deregister();

      // Verify memoization inside a single React component instance across two state renders.
      let rerender;
      const actions = [{ id: "a", title: "Open", imageColor: "#fff" }];
      const { JSDOM } = mobileReq("jsdom");
      const dom = new JSDOM("<!doctype html><div id='root'></div>");
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      const { createRoot } = mobileReq("react-dom/client");
      const root = createRoot(document.getElementById("root"));
      function Harness({ tick }) {
        return React.createElement(MenuView, { actions, title: "Menu " + tick });
      }
      React.act(() => root.render(React.createElement(Harness, { tick: 1 })));
      const colorCallsAfterFirst = rnMod.colorCalls;
      React.act(() => root.render(React.createElement(Harness, { tick: 2 })));
      const colorCallsAfterSecond = rnMod.colorCalls;
      React.act(() => root.unmount());

      console.log(JSON.stringify({
        sameProcessedRef: uiMod.seen[0].actions === uiMod.seen[1].actions,
        sameHash: uiMod.seen[0].hash === uiMod.seen[1].hash && uiMod.seen[0].hash.length > 0,
        noReprocessOnSameActions: colorCallsAfterSecond === colorCallsAfterFirst,
      }));
    `);

    expect(JSON.parse(raw)).toEqual({
      sameProcessedRef: true,
      sameHash: true,
      noReprocessOnSameActions: true,
    });
  });

  it("memoizes bound gt/m in @generaltranslation/react-core InternalGTProvider", () => {
    const raw = runMobileNode(`
      import { createRequire } from "node:module";
      const mobileReq = createRequire(process.cwd() + "/package.json");
      const gtReq = createRequire(mobileReq.resolve("gt-react-native/package.json"));
      const React = mobileReq("react");
      const { renderToStaticMarkup } = mobileReq("react-dom/server");
      const { I18nStore, ReactI18nCache, initializeI18nConfig, setI18nStore, setReactI18nCache, msg } = gtReq("@generaltranslation/react-core/pure");
      const { InternalGTProvider } = gtReq("@generaltranslation/react-core/components");
      const { useGT, useMessages } = gtReq("@generaltranslation/react-core/hooks");

      const cfg = { defaultLocale: "en", locales: ["en", "es"] };
      initializeI18nConfig(cfg, "SPA");
      setReactI18nCache(new ReactI18nCache(cfg));
      const store = new I18nStore();
      setI18nStore(store);

      const captured = [];
      const encoded = msg("Settings", { $context: "nav" });
      function Probe() {
        const gt = useGT();
        const m = useMessages();
        captured.push({ gt, m, a: gt("Hello {name}", { name: "World" }), b: m(encoded) });
        return null;
      }

      renderToStaticMarkup(
        React.createElement(
          InternalGTProvider,
          {
            locale: "en",
            enableI18n: true,
            translations: { en: {} },
            i18nStore: store,
            setLocale: () => {},
            setRegion: () => {},
            setEnableI18n: () => {},
          },
          React.createElement(Probe),
          React.createElement(Probe),
        ),
      );

      console.log(JSON.stringify({
        sharedGtRef: captured[0].gt === captured[1].gt,
        sharedMRef: captured[0].m === captured[1].m,
        a: captured[0].a,
        b: captured[0].b,
      }));
    `);

    expect(JSON.parse(raw)).toEqual({
      sharedGtRef: true,
      sharedMRef: true,
      a: "Hello World",
      b: "Settings",
    });
  });

  it("defers SHA-256 hashing in gt-i18n msg() and msgString() until $_hash is read (CJS and ESM)", () => {
    const raw = runMobileNode(`
      import { createRequire } from "node:module";
      import path from "node:path";
      import { pathToFileURL } from "node:url";

      const mobileReq = createRequire(process.cwd() + "/package.json");
      const gtReq = createRequire(mobileReq.resolve("gt-react-native/package.json"));
      const React = mobileReq("react");
      const { renderToStaticMarkup } = mobileReq("react-dom/server");
      const gtDistDir = path.dirname(gtReq.resolve("gt-i18n"));

      async function verifyModule(mod, internalMod, stringMod) {
        const { msg, decodeMsg, decodeOptions, mFallback } = mod;
        const { hashMessage, isEncodedTranslationOptions } = internalMod;
        const { msgString, hashStringMessage } = stringMod;

        const encoded = msg("Grove", { $context: "color theme name" });
        const encodedColon = msg("Error: failed", { $context: "toast" });
        const encodedPlural = msg("{n, plural, one {# thread} other {# threads}}", { n: 2, $context: "count" });
        const decoded = decodeOptions(encoded);
        const decodedPlural = decodeOptions(encodedPlural);

        const descBefore = Object.getOwnPropertyDescriptor(decoded, "$_hash");
        const isEncodedBefore = isEncodedTranslationOptions(decoded);
        const keysBefore = Object.keys(decoded);
        const fallbackText = mFallback(encoded);
        const fallbackColon = decodeMsg(encodedColon);
        const descAfterChecks = Object.getOwnPropertyDescriptor(decoded, "$_hash");

        const expectedHash = hashMessage("Grove", { $format: "ICU", $context: "color theme name" });
        const actualHash = decoded.$_hash;
        const descAfterRead = Object.getOwnPropertyDescriptor(decoded, "$_hash");

        const encodedStr = msgString("Grove", { $context: "color theme name" });
        const decodedStr = decodeOptions(encodedStr);
        const strDescBefore = Object.getOwnPropertyDescriptor(decodedStr, "$_hash");
        const strIsEncodedBefore = isEncodedTranslationOptions(decodedStr);
        const strKeysBefore = Object.keys(decodedStr);
        const strDescAfterChecks = Object.getOwnPropertyDescriptor(decodedStr, "$_hash");
        const expectedStrHash = hashStringMessage("Grove", { $context: "color theme name" });
        const actualStrHash = decodedStr.$_hash;
        const strDescAfterRead = Object.getOwnPropertyDescriptor(decodedStr, "$_hash");

        return {
          lazyGetterBeforeRead: typeof descBefore?.get === "function" && descBefore.enumerable === true,
          stillLazyAfterChecks: typeof descAfterChecks?.get === "function",
          isEncodedBefore,
          keysIncludeHash: keysBefore.includes("$_hash"),
          fallbackText,
          fallbackColon,
          hashMatches: actualHash === expectedHash && actualHash.length > 0,
          memoizedValueAfterRead:
            descAfterRead?.get === undefined &&
            descAfterRead?.value === expectedHash &&
            descAfterRead?.enumerable === true &&
            descAfterRead?.writable === true &&
            descAfterRead?.configurable === true,
          pluralLazyBefore: typeof Object.getOwnPropertyDescriptor(decodedPlural, "$_hash")?.get === "function",
          strLazyBefore: typeof strDescBefore?.get === "function" && strDescBefore.enumerable === true,
          strIsEncodedBefore,
          strKeysIncludeHash: strKeysBefore.includes("$_hash"),
          strStillLazyAfterChecks: typeof strDescAfterChecks?.get === "function",
          strHashMatches: actualStrHash === expectedStrHash && actualStrHash.length > 0,
          strMemoizedAfterRead:
            strDescAfterRead?.get === undefined && strDescAfterRead?.value === expectedStrHash,
        };
      }

      const cjsResult = await verifyModule(
        gtReq("gt-i18n"),
        gtReq("gt-i18n/internal"),
        gtReq("gt-i18n/internal/string"),
      );
      const esmResult = await verifyModule(
        await import(pathToFileURL(path.join(gtDistDir, "index.mjs")).href),
        await import(pathToFileURL(path.join(gtDistDir, "internal.mjs")).href),
        await import(pathToFileURL(path.join(gtDistDir, "internal-string.mjs")).href),
      );

      // Verify English InternalGTProvider m() never triggers $_hash, while Spanish m() resolves the translation lazily.
      const { I18nStore, ReactI18nCache, initializeI18nConfig, setI18nStore, setReactI18nCache, msg, decodeOptions } =
        gtReq("@generaltranslation/react-core/pure");
      const { InternalGTProvider } = gtReq("@generaltranslation/react-core/components");
      const { useMessages } = gtReq("@generaltranslation/react-core/hooks");
      const { hashMessage } = gtReq("gt-i18n/internal");

      const cfg = { defaultLocale: "en", locales: ["en", "es"] };
      initializeI18nConfig(cfg, "SPA");
      setReactI18nCache(new ReactI18nCache(cfg));
      const store = new I18nStore();
      setI18nStore(store);

      const enEncoded = msg("Grove", { $context: "theme" });
      const enPluralEncoded = msg("{n, plural, one {# thread} other {# threads}}", { n: 2, $context: "rows" });
      const esEncoded = msg("Settings", { $context: "sidebar" });
      const esHash = hashMessage("Settings", { $format: "ICU", $context: "sidebar" });

      let enRendered = "";
      let enPluralRendered = "";
      function EnProbe() {
        const m = useMessages();
        enRendered = m(enEncoded);
        enPluralRendered = m(enPluralEncoded);
        return null;
      }
      renderToStaticMarkup(
        React.createElement(
          InternalGTProvider,
          {
            locale: "en",
            enableI18n: true,
            translations: { en: {} },
            i18nStore: store,
            setLocale: () => {},
            setRegion: () => {},
            setEnableI18n: () => {},
          },
          React.createElement(EnProbe),
        ),
      );
      const enStillLazy = typeof Object.getOwnPropertyDescriptor(decodeOptions(enEncoded), "$_hash")?.get === "function";
      const enPluralStillLazy =
        typeof Object.getOwnPropertyDescriptor(decodeOptions(enPluralEncoded), "$_hash")?.get === "function";

      let esRendered = "";
      function EsProbe() {
        const m = useMessages();
        esRendered = m(esEncoded);
        return null;
      }
      renderToStaticMarkup(
        React.createElement(
          InternalGTProvider,
          {
            locale: "es",
            enableI18n: true,
            translations: { es: { [esHash]: "Configuración" } },
            i18nStore: store,
            setLocale: () => {},
            setRegion: () => {},
            setEnableI18n: () => {},
          },
          React.createElement(EsProbe),
        ),
      );
      const esHashMemoized = Object.getOwnPropertyDescriptor(decodeOptions(esEncoded), "$_hash")?.value === esHash;

      console.log(JSON.stringify({
        cjsResult,
        esmResult,
        enRendered,
        enPluralRendered,
        enStillLazy,
        enPluralStillLazy,
        esRendered,
        esHashMemoized,
      }));
    `);

    const expectedModuleResult = {
      lazyGetterBeforeRead: true,
      stillLazyAfterChecks: true,
      isEncodedBefore: true,
      keysIncludeHash: true,
      fallbackText: "Grove",
      fallbackColon: "Error: failed",
      hashMatches: true,
      memoizedValueAfterRead: true,
      pluralLazyBefore: true,
      strLazyBefore: true,
      strIsEncodedBefore: true,
      strKeysIncludeHash: true,
      strStillLazyAfterChecks: true,
      strHashMatches: true,
      strMemoizedAfterRead: true,
    };

    expect(JSON.parse(raw)).toEqual({
      cjsResult: expectedModuleResult,
      esmResult: expectedModuleResult,
      enRendered: "Grove",
      enPluralRendered: "2 threads",
      enStillLazy: true,
      enPluralStillLazy: true,
      esRendered: "Configuración",
      esHashMemoized: true,
    });
  });

  it("defers @expo/ui installOnUIRuntime until ensureExpoUIWorkletsInstalled or useNativeState is called", () => {
    const raw = runMobileNode(`
      import { createRequire, registerHooks } from "node:module";
      import path from "node:path";
      import { pathToFileURL } from "node:url";

      const mobileReq = createRequire(process.cwd() + "/package.json");
      const expoUiDir = path.dirname(mobileReq.resolve("@expo/ui/package.json"));
      const stateDir = path.join(expoUiDir, "build/State");

      const expoMock = "data:text/javascript," + encodeURIComponent(\`
        export let installCalls = 0;
        export const installedHolders = [];
        export function installOnUIRuntime(holder) {
          installCalls += 1;
          installedHolders.push(holder);
        }
        export function requireNativeModule(name) {
          return {
            ObservableState: class ObservableState {
              constructor(init) { this._v = init.value; }
              getValue() { return this._v; }
              setValue(next) { this._v = next.value; }
              setOnChange() {}
            },
            WorkletCallback: class WorkletCallback {},
          };
        }
        export function useReleasingSharedObject(factory) { return factory(); }
        export function useReleasingSharedObjectWithLifecycle({ factory }) { return factory(); }
      \`);
      const workletsMock = "data:text/javascript," + encodeURIComponent(\`
        export const uiRuntimeHolder = { id: "ui-runtime-holder" };
        export let serializerCalls = 0;
        export const worklets = {
          getUIRuntimeHolder: () => uiRuntimeHolder,
          registerCustomSerializable: () => { serializerCalls += 1; },
          isWorkletFunction: () => true,
          createSerializable: (fn) => fn,
        };
      \`);
      const reactMock = "data:text/javascript," + encodeURIComponent(\`
        export function useRef(initial) { return { current: initial }; }
      \`);

      const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "expo") return { url: expoMock, shortCircuit: true };
          if (specifier === "react") return { url: reactMock, shortCircuit: true };
          if (specifier === "./optionalWorklets" && context.parentURL?.includes("/@expo/ui/build/State/")) {
            return { url: workletsMock, shortCircuit: true };
          }
          if (specifier.startsWith("./") && context.parentURL?.includes("/@expo/ui/build/State/") && !specifier.endsWith(".js")) {
            return nextResolve(specifier + ".js", context);
          }
          return nextResolve(specifier, context);
        },
      });

      const expoMod = await import(expoMock);
      const workletsMod = await import(workletsMock);
      const stateMod = await import(pathToFileURL(path.join(stateDir, "index.js")).href);

      const callsAfterImport = {
        install: expoMod.installCalls,
        serializer: workletsMod.serializerCalls,
      };

      const state = stateMod.useNativeState("hello");
      const callsAfterUseNativeState = {
        install: expoMod.installCalls,
        serializer: workletsMod.serializerCalls,
        holderMatched: expoMod.installedHolders[0] === workletsMod.uiRuntimeHolder,
        initialValue: state.get(),
      };

      state.set("world");
      stateMod.ensureExpoUIWorkletsInstalled();
      stateMod.ensureExpoUIWorkletsInstalled();
      const callsAfterExplicitEnsure = {
        install: expoMod.installCalls,
        serializer: workletsMod.serializerCalls,
        updatedValue: state.value,
      };

      hooks.deregister();

      console.log(JSON.stringify({
        callsAfterImport,
        callsAfterUseNativeState,
        callsAfterExplicitEnsure,
      }));
    `);

    expect(JSON.parse(raw)).toEqual({
      callsAfterImport: { install: 0, serializer: 0 },
      callsAfterUseNativeState: {
        install: 1,
        serializer: 1,
        holderMatched: true,
        initialValue: "hello",
      },
      callsAfterExplicitEnsure: {
        install: 1,
        serializer: 1,
        updatedValue: "world",
      },
    });
  });
});
