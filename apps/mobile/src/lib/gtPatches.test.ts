import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const MOBILE_ROOT = NodeURL.fileURLToPath(new URL("../../", import.meta.url));

function runMobileNode(script: string, env?: NodeJS.ProcessEnv): string {
  return NodeChildProcess.execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: MOBILE_ROOT,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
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

  it("respects _messages preloading and preserves invariant hook order in react-core useGT/useMessages across dev and prod transitions", () => {
    const devRaw = runMobileNode(
      `
      import { createRequire } from "node:module";
      import path from "node:path";
      import { pathToFileURL } from "node:url";

      const mobileReq = createRequire(process.cwd() + "/package.json");
      const gtReq = createRequire(mobileReq.resolve("gt-react-native/package.json"));
      const React = mobileReq("react");
      const { createRoot } = mobileReq("react-dom/client");
      const { JSDOM } = mobileReq("jsdom");

      const dom = new JSDOM("<!doctype html><div id='root'></div>");
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;

      const reactCoreDir = path.dirname(gtReq.resolve("@generaltranslation/react-core/hooks"));
      const esmPure = await import(pathToFileURL(path.join(reactCoreDir, "pure.mjs")).href);
      const esmComponents = await import(pathToFileURL(path.join(reactCoreDir, "components.mjs")).href);
      const esmHooks = await import(pathToFileURL(path.join(reactCoreDir, "hooks.mjs")).href);
      const cjsPure = gtReq("@generaltranslation/react-core/pure");
      const cjsComponents = gtReq("@generaltranslation/react-core/components");
      const cjsHooks = gtReq("@generaltranslation/react-core/hooks");

      async function verifyRuntime(pureMod, compMod, hookMod) {
        const { I18nStore, ReactI18nCache, initializeI18nConfig, setI18nStore, setReactI18nCache, msg } = pureMod;
        const { InternalGTProvider } = compMod;
        const { useGT, useMessages } = hookMod;

        const baseCfg = {
          defaultLocale: "en",
          locales: ["en", "es"],
          devApiKey: "dev-key",
          projectId: "proj-id",
          _disableDevHotReload: true,
        };
        if (globalThis.__generaltranslation?.i18n) delete globalThis.__generaltranslation.i18n;
        if (globalThis.__generaltranslation?.reactCore) delete globalThis.__generaltranslation.reactCore.i18nStore;
        const cfg = initializeI18nConfig(baseCfg, "SPA");
        setReactI18nCache(new ReactI18nCache(baseCfg));
        const store = new I18nStore();
        setI18nStore(store);

        const translatedLookups = [];
        const dynamicTranslations = new Map();
        const origGetSnap = store.getTranslateSnapshot.bind(store);
        store.getTranslateSnapshot = (lookup, snap) => {
          const hit = dynamicTranslations.get(lookup.locale + "|" + lookup.message + "|" + (lookup.options?.$context ?? ""));
          if (hit !== undefined) return hit;
          return origGetSnap(lookup, snap);
        };
        store.translate = async (lookup) => {
          translatedLookups.push({
            locale: lookup.locale,
            message: lookup.message,
            context: lookup.options?.$context ?? null,
          });
        };

        const encodedM = msg("Preload M", { $context: "ctx-m" });
        const refs = [];
        const outputs = [];
        let slot0Mounts = 0;
        function Probe({ gtMsgs, mMsgs, slot }) {
          React.useEffect(() => {
            if (slot === 0) slot0Mounts += 1;
          }, [slot]);
          const gt = useGT(gtMsgs);
          const m = useMessages(mMsgs);
          refs[slot] = { gt, m };
          outputs[slot] = {
            gtText: gt("Preload GT", { $context: "ctx-gt" }),
            mText: m(encodedM),
          };
          return null;
        }

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        // Render 1: fast path (dev hot reload disabled), no _messages.
        React.act(() => {
          root.render(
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
              React.createElement(Probe, { slot: 0 }),
              React.createElement(Probe, { slot: 1 }),
            ),
          );
        });
        const r1SharedGt = refs[0].gt === refs[1].gt;
        const r1SharedM = refs[0].m === refs[1].m;

        // Render 2: flip dev hot reload ON and pass _messages to useGT and useMessages on the SAME mounted components.
        cfg.runtimeConfig._disableDevHotReload = false;
        const gtPreload = [{ message: "Preload GT", $context: "ctx-gt" }];
        const mPreload = [{ message: "Preload M", $context: "ctx-m" }];
        React.act(() => {
          root.render(
            React.createElement(
              InternalGTProvider,
              {
                locale: "es",
                enableI18n: true,
                translations: { es: {} },
                i18nStore: store,
                setLocale: () => {},
                setRegion: () => {},
                setEnableI18n: () => {},
              },
              React.createElement(Probe, { slot: 0, gtMsgs: gtPreload, mMsgs: mPreload }),
              React.createElement(Probe, { slot: 1, gtMsgs: gtPreload, mMsgs: mPreload }),
            ),
          );
        });
        const preloadedGt = translatedLookups.some((l) => l.locale === "es" && l.message === "Preload GT" && l.context === "ctx-gt");
        const preloadedM = translatedLookups.some((l) => l.locale === "es" && l.message === "Preload M" && l.context === "ctx-m");

        // Emit translation events for preloaded lookups and verify live re-render.
        dynamicTranslations.set("es|Preload GT|ctx-gt", "Precargar GT");
        dynamicTranslations.set("es|Preload M|ctx-m", "Precargar M");
        React.act(() => {
          store.emitTranslateEvent({
            locale: "es",
            message: "Preload GT",
            options: { $format: "ICU", $locale: "es", $context: "ctx-gt" },
          });
          store.emitTranslateEvent({
            locale: "es",
            message: "Preload M",
            options: { $format: "ICU", $locale: "es", $context: "ctx-m" },
          });
        });
        const hotUpdatedGt = outputs[0].gtText;
        const hotUpdatedM = outputs[0].mText;

        // Render 3: flip dev hot reload back OFF and clear _messages on the SAME mounted components.
        cfg.runtimeConfig._disableDevHotReload = true;
        React.act(() => {
          root.render(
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
              React.createElement(Probe, { slot: 0 }),
              React.createElement(Probe, { slot: 1 }),
            ),
          );
        });
        const r3SharedGt = refs[0].gt === refs[1].gt;
        const r3SharedM = refs[0].m === refs[1].m;
        const singleMountAcrossFastHotFast = slot0Mounts === 1;

        // Render 4: transition context without gt/m -> with gt/m -> without gt/m on one mounted component.
        const { getGTContext } = hookMod === cjsHooks
          ? gtReq(path.join(reactCoreDir, "context/context.cjs"))
          : await import(pathToFileURL(path.join(reactCoreDir, "context/context.mjs")).href);
        const GTContext = getGTContext();
        const fastGtRef = refs[0].gt;
        const fastMRef = refs[0].m;
        const baseCtx = {
          translationsSnapshot: { en: {} },
          dictionariesSnapshot: {},
          i18nStore: store,
          locale: "en",
          enableI18n: true,
        };
        let toggleMounts = 0;
        const toggleSeen = [];
        function ToggleProbe({ msgs }) {
          React.useEffect(() => {
            toggleMounts += 1;
          }, []);
          const gt = useGT(msgs);
          const m = useMessages(msgs);
          toggleSeen.push({ gt, m, text: gt("Preload GT", { $context: "ctx-gt" }), mText: m(encodedM) });
          return null;
        }
        React.act(() => {
          root.render(
            React.createElement(
              GTContext.Provider,
              { value: baseCtx },
              React.createElement(ToggleProbe, { msgs: gtPreload }),
            ),
          );
        });
        React.act(() => {
          root.render(
            React.createElement(
              GTContext.Provider,
              { value: { ...baseCtx, gt: fastGtRef, m: fastMRef } },
              React.createElement(ToggleProbe, { msgs: undefined }),
            ),
          );
        });
        React.act(() => {
          root.render(
            React.createElement(
              GTContext.Provider,
              { value: baseCtx },
              React.createElement(ToggleProbe, { msgs: gtPreload }),
            ),
          );
        });
        const r4FallbackText = toggleSeen[0].text;
        const r4SingleMount = toggleMounts === 1 && toggleSeen[1].gt === fastGtRef && toggleSeen[1].m === fastMRef;

        React.act(() => root.unmount());
        container.remove();

        return {
          r1SharedGt,
          r1SharedM,
          preloadedGt,
          preloadedM,
          hotUpdatedGt,
          hotUpdatedM,
          r3SharedGt,
          r3SharedM,
          singleMountAcrossFastHotFast,
          r4FallbackText,
          r4SingleMount,
        };
      }

      const cjs = await verifyRuntime(cjsPure, cjsComponents, cjsHooks);
      const esm = await verifyRuntime(esmPure, esmComponents, esmHooks);
      console.log(JSON.stringify({ cjs, esm }));
      `,
      { NODE_ENV: "development" },
    );

    const expectedDev = {
      r1SharedGt: true,
      r1SharedM: true,
      preloadedGt: true,
      preloadedM: true,
      hotUpdatedGt: "Precargar GT",
      hotUpdatedM: "Precargar M",
      r3SharedGt: true,
      r3SharedM: true,
      singleMountAcrossFastHotFast: true,
      r4FallbackText: "Preload GT",
      r4SingleMount: true,
    };
    expect(JSON.parse(devRaw)).toEqual({ cjs: expectedDev, esm: expectedDev });

    const prodRaw = runMobileNode(
      `
      import { createRequire } from "node:module";
      import path from "node:path";

      const mobileReq = createRequire(process.cwd() + "/package.json");
      const gtReq = createRequire(mobileReq.resolve("gt-react-native/package.json"));
      const React = mobileReq("react");
      const { flushSync } = mobileReq("react-dom");
      const { createRoot } = mobileReq("react-dom/client");
      const { JSDOM } = mobileReq("jsdom");

      const dom = new JSDOM("<!doctype html><div id='root'></div>");
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;

      const reactCoreDir = path.dirname(gtReq.resolve("@generaltranslation/react-core/hooks"));
      const { I18nStore, ReactI18nCache, initializeI18nConfig, setI18nStore, setReactI18nCache, msg } =
        gtReq("@generaltranslation/react-core/pure");
      const { InternalGTProvider } = gtReq("@generaltranslation/react-core/components");
      const { useGT, useMessages } = gtReq("@generaltranslation/react-core/hooks");
      const { getGTContext } = gtReq(path.join(reactCoreDir, "context/context.cjs"));

      const cfg = { defaultLocale: "en", locales: ["en", "es"] };
      initializeI18nConfig(cfg, "SPA");
      setReactI18nCache(new ReactI18nCache(cfg));
      const store = new I18nStore();
      setI18nStore(store);

      const GTContext = getGTContext();
      const encoded = msg("Hello {name}", { name: "Ada" });
      let capturedFastGt;
      let capturedFastM;
      function CaptureFast() {
        capturedFastGt = useGT();
        capturedFastM = useMessages();
        return null;
      }

      const root = createRoot(document.getElementById("root"));
      flushSync(() => {
        root.render(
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
            React.createElement(CaptureFast),
          ),
        );
      });

      let mounts = 0;
      const seen = [];
      function Probe({ msgs }) {
        React.useEffect(() => {
          mounts += 1;
        }, []);
        const gt = useGT(msgs);
        const m = useMessages(msgs);
        seen.push({ gt, m, text: gt("Hello {name}", { name: "Ada" }), mText: m(encoded) });
        return null;
      }

      const baseCtx = {
        translationsSnapshot: { en: {} },
        dictionariesSnapshot: {},
        i18nStore: store,
        locale: "en",
        enableI18n: true,
      };
      // Transition same mounted Probe: without gt/m -> with gt/m -> without gt/m in production mode.
      flushSync(() => {
        root.render(
          React.createElement(
            GTContext.Provider,
            { value: baseCtx },
            React.createElement(Probe, { msgs: [{ message: "Hello {name}" }] }),
          ),
        );
      });
      flushSync(() => {
        root.render(
          React.createElement(
            GTContext.Provider,
            { value: { ...baseCtx, gt: capturedFastGt, m: capturedFastM } },
            React.createElement(Probe, { msgs: undefined }),
          ),
        );
      });
      flushSync(() => {
        root.render(
          React.createElement(
            GTContext.Provider,
            { value: baseCtx },
            React.createElement(Probe, { msgs: [{ message: "Hello {name}" }] }),
          ),
        );
      });
      flushSync(() => root.unmount());

      console.log(JSON.stringify({
        mounts,
        renders: seen.length,
        usedFastOnMiddleRender: seen[1].gt === capturedFastGt && seen[1].m === capturedFastM,
        allHelloAda: seen.every((s) => s.text === "Hello Ada" && s.mText === "Hello Ada"),
      }));
      `,
      { NODE_ENV: "production" },
    );

    expect(JSON.parse(prodRaw)).toEqual({
      mounts: 1,
      renders: 3,
      usedFastOnMiddleRender: true,
      allHelloAda: true,
    });
  });

  it("preserves msg()/msgString() === value equality without SHA-256 on English boot, resolves non-English lazily, and bounds cache at 4096", () => {
    const raw = runMobileNode(`
      import { createRequire } from "node:module";
      import path from "node:path";
      import { pathToFileURL } from "node:url";

      const mobileReq = createRequire(process.cwd() + "/package.json");
      const gtReq = createRequire(mobileReq.resolve("gt-react-native/package.json"));
      const gtDistDir = path.dirname(gtReq.resolve("gt-i18n"));
      const React = mobileReq("react");
      const { renderToStaticMarkup } = mobileReq("react-dom/server");

      async function verifyEqualityAndBounds(mod, internalMod, stringMod) {
        const { msg, decodeOptions, mFallback } = mod;
        const { hashMessage } = internalMod;
        const { msgString } = stringMod;

        const a1 = msg("Hello {name}", { name: "Ada" });
        const a2 = msg("Hello {name}", { name: "Ada" });
        const reordered1 = msg("Hi {a} {b}", { a: "1", b: "2" });
        const reordered2 = msg("Hi {a} {b}", { b: "2", a: "1" });
        const numOpt = msg("Count: {n}", { n: 1000 });
        const strOpt = msg("Count: {n}", { n: "1000" });
        const icuOpt = msg("Grove", { $context: "theme" });
        const literalOpt = msgString("Grove", { $context: "theme" });
        const literalOpt2 = msgString("Grove", { $context: "theme" });
        const explicitH1 = msg("Settings", { $_hash: "h1" });
        const explicitH2 = msg("Settings", { $_hash: "h2" });
        const explicitH1Again = msg("Settings", { $_hash: "h1" });

        // Decode & fallback must NOT trigger lazy $_hash.
        const decodedA = decodeOptions(a1);
        const fallbackA = mFallback(a1);
        const stillLazyBeforeSpanish = typeof Object.getOwnPropertyDescriptor(decodedA, "$_hash")?.get === "function";

        // Materialize $_hash (as Spanish lookup does) and verify repeated msg() still returns exact === token.
        const expectedHash = hashMessage("Hello {name}", { $format: "ICU" });
        const resolvedHash = decodedA.$_hash;
        const memoizedAfterRead =
          Object.getOwnPropertyDescriptor(decodedA, "$_hash")?.get === undefined &&
          Object.getOwnPropertyDescriptor(decodedA, "$_hash")?.value === expectedHash;
        const a3AfterMaterialize = msg("Hello {name}", { name: "Ada" });

        // Fill remaining slots up to 4096 unique lazy entries; verify first 4096 stay lazy & non-evicting,
        // and entry 4097+ falls back cleanly to standard encodeMsg while preserving ===.
        const bulkFirst = msg("Bulk 0", { $context: "cap-test" });
        for (let i = 1; i <= 4100; i++) {
          msg("Bulk " + i, { $context: "cap-test" });
        }
        const bulkFirstAgain = msg("Bulk 0", { $context: "cap-test" });
        const bulkFirstStillLazy =
          typeof Object.getOwnPropertyDescriptor(decodeOptions(bulkFirst), "$_hash")?.get === "function";
        const overflow1 = msg("Bulk overflow", { $context: "cap-test" });
        const overflow2 = msg("Bulk overflow", { $context: "cap-test" });
        const overflowTail = overflow1.slice(overflow1.lastIndexOf(":") + 1);
        const overflowUsedStandardEncodeMsg =
          !overflowTail.startsWith("\\0t3m") && (overflowTail.startsWith("ey") || overflowTail.startsWith("e3"));
        const overflowDecoded = decodeOptions(overflow1);

        return {
          sameValueEqual: a1 === a2,
          sameAfterMaterialize: a1 === a3AfterMaterialize,
          reorderedEqual: reordered1 === reordered2,
          numberAndStringDistinct: numOpt !== strOpt,
          msgAndMsgStringDistinct: icuOpt !== literalOpt,
          msgStringEqual: literalOpt === literalOpt2,
          explicitHashDistinct: explicitH1 !== explicitH2 && explicitH1 === explicitH1Again,
          fallbackA,
          stillLazyBeforeSpanish,
          resolvedHashMatches: resolvedHash === expectedHash && resolvedHash.length > 0,
          memoizedAfterRead,
          bulkFirstKeptNonEvicting: bulkFirst === bulkFirstAgain && bulkFirstStillLazy,
          overflowEqual: overflow1 === overflow2,
          overflowUsedStandardEncodeMsg,
          overflowDecodesCleanly: overflowDecoded?.$_source === "Bulk overflow" && overflowDecoded?.$context === "cap-test",
        };
      }

      // Verify English InternalGTProvider render keeps $_hash lazy while Spanish resolves & memoizes it
      // BEFORE filling the 4096 lazy cache cap below.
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

      const en1 = msg("Hello {name}", { name: "Ada", $context: "greeting" });
      const en2 = msg("Hello {name}", { name: "Ada", $context: "greeting" });
      let enOut = "";
      function EnProbe() {
        const m = useMessages();
        enOut = m(en1);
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
      const enStillLazyAfterRender = typeof Object.getOwnPropertyDescriptor(decodeOptions(en1), "$_hash")?.get === "function";

      const esHash = hashMessage("Hello {name}", { $format: "ICU", $context: "greeting" });
      let esOut = "";
      function EsProbe() {
        const m = useMessages();
        esOut = m(en1);
        return null;
      }
      renderToStaticMarkup(
        React.createElement(
          InternalGTProvider,
          {
            locale: "es",
            enableI18n: true,
            translations: { es: { [esHash]: "Hola {name}" } },
            i18nStore: store,
            setLocale: () => {},
            setRegion: () => {},
            setEnableI18n: () => {},
          },
          React.createElement(EsProbe),
        ),
      );
      const esMemoized = Object.getOwnPropertyDescriptor(decodeOptions(en1), "$_hash")?.value === esHash;

      const cjs = await verifyEqualityAndBounds(
        gtReq("gt-i18n"),
        gtReq("gt-i18n/internal"),
        gtReq("gt-i18n/internal/string"),
      );
      const esm = await verifyEqualityAndBounds(
        await import(pathToFileURL(path.join(gtDistDir, "index.mjs")).href),
        await import(pathToFileURL(path.join(gtDistDir, "internal.mjs")).href),
        await import(pathToFileURL(path.join(gtDistDir, "internal-string.mjs")).href),
      );

      console.log(JSON.stringify({
        cjs,
        esm,
        enEqual: en1 === en2,
        enOut,
        enStillLazyAfterRender,
        esOut,
        esMemoized,
      }));
    `);

    const expected = {
      sameValueEqual: true,
      sameAfterMaterialize: true,
      reorderedEqual: true,
      numberAndStringDistinct: true,
      msgAndMsgStringDistinct: true,
      msgStringEqual: true,
      explicitHashDistinct: true,
      fallbackA: "Hello Ada",
      stillLazyBeforeSpanish: true,
      resolvedHashMatches: true,
      memoizedAfterRead: true,
      bulkFirstKeptNonEvicting: true,
      overflowEqual: true,
      overflowUsedStandardEncodeMsg: true,
      overflowDecodesCleanly: true,
    };

    expect(JSON.parse(raw)).toEqual({
      cjs: expected,
      esm: expected,
      enEqual: true,
      enOut: "Hello Ada",
      enStillLazyAfterRender: true,
      esOut: "Hola Ada",
      esMemoized: true,
    });
  });

  it("routes numeric placeholders through @generaltranslation/format for locale grouping while fast-pathing plain strings (CJS and ESM)", () => {
    const raw = runMobileNode(`
      import { createRequire } from "node:module";
      import path from "node:path";
      import { pathToFileURL } from "node:url";

      const mobileReq = createRequire(process.cwd() + "/package.json");
      const gtReq = createRequire(mobileReq.resolve("gt-react-native/package.json"));
      const gtDistDir = path.dirname(gtReq.resolve("gt-i18n"));

      async function verifyInterpolation(mod, internalMod) {
        const { gtFallback } = mod;
        const { initializeI18nConfig, getI18nConfig } = internalMod;

        initializeI18nConfig({ defaultLocale: "en", locales: ["en", "en-US", "de-DE"] });
        const cfg = getI18nConfig();
        const origFormat = cfg.formatMessage.bind(cfg);
        let formatCalls = 0;
        cfg.formatMessage = (...args) => {
          formatCalls += 1;
          return origFormat(...args);
        };

        const plainStr = gtFallback("Hello {name}", { name: "Ada", $locale: "en-US" });
        const callsAfterString = formatCalls;

        // Numeric placeholder {n} must NOT hit the string-only fast path: it must route through @generaltranslation/format.
        const plainNum = gtFallback("Count: {n}", { n: 1000, $locale: "en-US" });
        const callsAfterPlainNum = formatCalls;

        // Locale-grouped number formatting via @generaltranslation/format / Intl.NumberFormat.
        const groupedEn = gtFallback("Total: {n, number}", { n: 1000, $locale: "en-US" });
        const groupedDe = gtFallback("Total: {n, number}", { n: 1000, $locale: "de-DE" });
        const pluralEn = gtFallback("{n, plural, one {# item} other {# items}}", { n: 1000, $locale: "en-US" });
        const pluralDe = gtFallback("{n, plural, one {# item} other {# items}}", { n: 1000, $locale: "de-DE" });

        return {
          plainStr,
          stringUsedFastPath: callsAfterString === 0,
          plainNum,
          numberRoutedThroughFormat: callsAfterPlainNum === 1,
          groupedEn,
          groupedDe,
          pluralEn,
          pluralDe,
        };
      }

      const cjs = await verifyInterpolation(gtReq("gt-i18n"), gtReq("gt-i18n/internal"));
      const esm = await verifyInterpolation(
        await import(pathToFileURL(path.join(gtDistDir, "index.mjs")).href),
        await import(pathToFileURL(path.join(gtDistDir, "internal.mjs")).href),
      );
      console.log(JSON.stringify({ cjs, esm }));
    `);

    const expected = {
      plainStr: "Hello Ada",
      stringUsedFastPath: true,
      plainNum: "Count: 1000",
      numberRoutedThroughFormat: true,
      groupedEn: "Total: 1,000",
      groupedDe: "Total: 1.000",
      pluralEn: "1,000 items",
      pluralDe: "1.000 items",
    };

    expect(JSON.parse(raw)).toEqual({
      cjs: expected,
      esm: expected,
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
