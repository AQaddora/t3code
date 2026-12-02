import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { requireNativeModule } from "expo";
import * as ExpoCrypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { msg } from "gt-react-native";

import { DpopProof } from "@t3tools/client-runtime/relay";
import { DpopPublicJwk } from "@t3tools/shared/dpopCommon";

import { markPerfProbe } from "../../connection/app-state-wakeups";
import { m } from "../../i18n/messages";

export class CloudDpopError extends Schema.TaggedError<CloudDpopError>()("CloudDpopError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

function lazyCloudDpopError(formatMessage: () => string) {
  return (cause: unknown) => new CloudDpopError({ message: formatMessage(), cause });
}

const DpopPrivateJwkSchema = Schema.Struct({
  ...DpopPublicJwk.fields,
  d: Schema.String,
});

const DpopStoredKeySchema = Schema.Struct({
  ...DpopPublicJwk.fields,
  d: Schema.String,
  verified: Schema.optional(Schema.Boolean),
  thumbprint: Schema.optional(Schema.String),
});

const DpopStoredKeyJson = Schema.fromJsonString(DpopStoredKeySchema);
const decodeDpopStoredKeyJson = Schema.decodeUnknownEffect(DpopStoredKeyJson);
const encodeDpopStoredKeyJson = Schema.encodeEffect(DpopStoredKeyJson);

function toExpoDigestAlgorithm(algorithm: Digest.Algorithm): ExpoCrypto.CryptoDigestAlgorithm {
  switch (algorithm.name) {
    case "MD5":
      return ExpoCrypto.CryptoDigestAlgorithm.MD5;
    case "SHA-1":
      return ExpoCrypto.CryptoDigestAlgorithm.SHA1;
    case "SHA-256":
      return ExpoCrypto.CryptoDigestAlgorithm.SHA256;
    case "SHA-384":
      return ExpoCrypto.CryptoDigestAlgorithm.SHA384;
    case "SHA-512":
      return ExpoCrypto.CryptoDigestAlgorithm.SHA512;
  }
}

// Hermes has no SubtleCrypto, so Effect's WebCrypto layers cannot back these services. Native
// expo-crypto hashes synchronously in the promise executor, so this costs a microtask, not a task.
const digest = (algorithm: Digest.Algorithm, data: Uint8Array) =>
  Effect.promise(async () => {
    const input = new Uint8Array(data.length);
    input.set(data);
    return new Uint8Array(await ExpoCrypto.digest(toExpoDigestAlgorithm(algorithm), input));
  });

export const layer = Layer.mergeAll(
  Layer.succeed(SecureRandom.SecureRandom, SecureRandom.make(ExpoCrypto.getRandomBytes)),
  Layer.succeed(
    Digest.Digest,
    Digest.Digest.of({
      digest,
      digestHex: Effect.fn("Digest.Digest.digestHex")((algorithm, data) =>
        Effect.map(digest(algorithm, data), Hex.encode),
      ),
    }),
  ),
);

type DpopPrivateJwk = typeof DpopPrivateJwkSchema.Type;

export interface DpopProofKeyPair {
  readonly privateJwk: DpopPrivateJwk;
  readonly publicJwk: DpopPublicJwk;
}

const DPOP_PROOF_KEY_STORAGE_KEY = "t3code.cloud.dpop-proof-key";

interface NativeDpopKeys {
  /** A 32-byte private scalar followed by its 65-byte uncompressed public point. */
  generateDpopKey(): Promise<Uint8Array>;
  dpopKeyMatches(privateKey: Uint8Array, publicKey: Uint8Array): Promise<boolean>;
  /** ES256 over the signing input, as the raw 64-byte `r‖s` pair. */
  signDpop(privateKey: Uint8Array, signingInput: Uint8Array): Promise<Uint8Array>;
  /**
   * Synchronous forms, so a launch connect signs in the task that starts it. A native build
   * older than this bundle lacks them.
   */
  dpopKeyMatchesSync?: (privateKey: Uint8Array, publicKey: Uint8Array) => boolean;
  signDpopSync?: (privateKey: Uint8Array, signingInput: Uint8Array) => Uint8Array;
}

// Platform crypto: in Hermes, @noble/curves blocks JS for about a second on its first P-256 key.
let dpopKeys: NativeDpopKeys | undefined;
const nativeDpopKeys = () => (dpopKeys ??= requireNativeModule<NativeDpopKeys>("T3NativeControls"));

function readStoredDpopKey(): Effect.Effect<string | null, CloudDpopError> {
  const onError = lazyCloudDpopError(() => m(msg("Could not read the DPoP proof key.")));
  let getItemSync: ((key: string) => string | null) | null = null;
  try {
    const fn = SecureStore.getItem;
    if (typeof fn === "function") getItemSync = fn;
  } catch {
    getItemSync = null;
  }
  return getItemSync
    ? Effect.try({
        try: () => getItemSync(DPOP_PROOF_KEY_STORAGE_KEY),
        catch: onError,
      })
    : Effect.tryPromise({
        try: () => SecureStore.getItemAsync(DPOP_PROOF_KEY_STORAGE_KEY),
        catch: onError,
      });
}

function base64UrlToBytes(value: string): Uint8Array {
  return Result.getOrThrow(Base64Url.decode(value));
}

function coordinateBytes(value: string): Uint8Array {
  const bytes = base64UrlToBytes(value);
  if (bytes.length !== 32 || Base64Url.encode(bytes) !== value) {
    throw new Error(m(msg("DPoP key coordinate is not 32 canonical bytes.")));
  }
  return bytes;
}

function uncompressedPublicKeyFromJwk(jwk: DpopPublicJwk): Uint8Array {
  const publicKey = new Uint8Array(65);
  publicKey[0] = 0x04;
  publicKey.set(coordinateBytes(jwk.x), 1);
  publicKey.set(coordinateBytes(jwk.y), 33);
  return publicKey;
}

function publicJwkFromUncompressedPublicKey(publicKey: Uint8Array): DpopPublicJwk {
  if (publicKey.length !== 65 || publicKey[0] !== 0x04) {
    throw new Error(m(msg("Generated DPoP public key is not an uncompressed P-256 point.")));
  }
  return {
    kty: "EC",
    crv: "P-256",
    x: Base64Url.encode(publicKey.slice(1, 33)),
    y: Base64Url.encode(publicKey.slice(33, 65)),
  };
}

function privateJwkFromPrivateKey(
  privateKey: Uint8Array,
  publicJwk: DpopPublicJwk,
): DpopPrivateJwk {
  return { ...publicJwk, d: Base64Url.encode(privateKey) };
}

export const generateDpopProofKeyPair = Effect.fn("dpop.generateDpopProofKeyPair")(
  function* (): Effect.fn.Return<DpopProofKeyPair, CloudDpopError> {
    const key = yield* Effect.tryPromise({
      try: () => nativeDpopKeys().generateDpopKey(),
      catch: lazyCloudDpopError(() => m(msg("Could not generate the DPoP key pair."))),
    });
    const publicJwk = yield* Effect.try({
      try: () => publicJwkFromUncompressedPublicKey(key.slice(32)),
      catch: lazyCloudDpopError(() => m(msg("Generated DPoP public key is invalid."))),
    });
    return { privateJwk: privateJwkFromPrivateKey(key.slice(0, 32), publicJwk), publicJwk };
  },
);

const invalidStoredKey = () =>
  new CloudDpopError({ message: m(msg("Stored DPoP proof key is invalid.")) });

const requireMatch = (ok: boolean) => (ok ? Effect.void : Effect.fail(invalidStoredKey()));

/** Throws when the stored key cannot be decoded; the returned check fails when it does not match. */
const checkStoredKey = (privateJwk: DpopPrivateJwk): Effect.Effect<void, CloudDpopError> => {
  const { d, ...publicJwk } = privateJwk;
  const privateKey = base64UrlToBytes(d);
  const publicKey = uncompressedPublicKeyFromJwk(publicJwk);
  const keys = nativeDpopKeys();
  if (keys.dpopKeyMatchesSync) return requireMatch(keys.dpopKeyMatchesSync(privateKey, publicKey));
  const matches = keys.dpopKeyMatches(privateKey, publicKey);
  // Observed here so a key that is never verified does not report an unhandled rejection.
  matches.catch(() => undefined);
  return Effect.tryPromise({ try: () => matches, catch: () => invalidStoredKey() }).pipe(
    Effect.flatMap(requireMatch),
  );
};

interface LoadedKeyPairWithMetadata {
  readonly keyPair: DpopProofKeyPair;
  readonly verified: Effect.Effect<void, CloudDpopError>;
  readonly isVerified: boolean;
  readonly cachedThumbprint: string | undefined;
  readonly needsMetadataPersist: boolean;
}

/**
 * Loads the saved key pair or generates a new one. When the persisted entry already carries
 * `verified: true` (written after native P-256 verification or fresh generation) and valid
 * canonical coordinates, cold launch skips `dpopKeyMatchesSync` and reuses any cached thumbprint.
 */
const loadOrCreateUnverifiedKeyPair = Effect.fn("dpop.loadOrCreateUnverifiedKeyPair")(
  function* (): Effect.fn.Return<LoadedKeyPairWithMetadata, CloudDpopError> {
    const stored = yield* readStoredDpopKey();
    if (stored) {
      const decoded = yield* decodeDpopStoredKeyJson(stored).pipe(
        Effect.mapError(lazyCloudDpopError(() => m(msg("Stored DPoP proof key is invalid.")))),
      );
      const {
        verified: storedVerified,
        thumbprint: storedThumbprint,
        ...storedPrivateJwk
      } = decoded;
      const { d: _d, ...publicJwk } = storedPrivateJwk;
      const cachedThumbprint =
        typeof storedThumbprint === "string" && storedThumbprint.length > 0
          ? storedThumbprint
          : undefined;

      if (storedVerified === true) {
        // Still validate canonical 32-byte coordinate lengths in pure JS; skips native EC math.
        yield* Effect.try({
          try: () => {
            coordinateBytes(storedPrivateJwk.d);
            uncompressedPublicKeyFromJwk(publicJwk);
          },
          catch: () => invalidStoredKey(),
        });
        return {
          keyPair: { privateJwk: storedPrivateJwk, publicJwk },
          verified: Effect.void,
          isVerified: true,
          cachedThumbprint,
          needsMetadataPersist: cachedThumbprint === undefined,
        };
      }

      const verified = yield* Effect.try({
        try: () => checkStoredKey(storedPrivateJwk),
        catch: () => invalidStoredKey(),
      });
      return {
        keyPair: { privateJwk: storedPrivateJwk, publicJwk },
        verified,
        isVerified: false,
        cachedThumbprint: undefined,
        needsMetadataPersist: true,
      };
    }

    const generated = yield* generateDpopProofKeyPair();
    const encodedStoredKey = yield* encodeDpopStoredKeyJson({
      ...generated.privateJwk,
      verified: true,
    }).pipe(
      Effect.mapError(lazyCloudDpopError(() => m(msg("Could not encode the DPoP proof key.")))),
    );
    yield* Effect.tryPromise({
      try: () => SecureStore.setItemAsync(DPOP_PROOF_KEY_STORAGE_KEY, encodedStoredKey),
      catch: lazyCloudDpopError(() => m(msg("Could not store the DPoP proof key."))),
    });
    return {
      keyPair: generated,
      verified: Effect.void,
      isVerified: true,
      cachedThumbprint: undefined,
      needsMetadataPersist: true,
    };
  },
);

export const loadOrCreateDpopProofKeyPair = Effect.fn("dpop.loadOrCreateDpopProofKeyPair")(
  function* (): Effect.fn.Return<DpopProofKeyPair, CloudDpopError> {
    const { keyPair, verified } = yield* loadOrCreateUnverifiedKeyPair();
    yield* verified;
    return keyPair;
  },
);

let firstProofMarked = false;
const markFirstProof = Effect.sync(() => {
  if (firstProofMarked) return;
  firstProofMarked = true;
  markPerfProbe("dpop-proof-ready");
});

const signError = (cause: unknown) =>
  new DpopProof.DpopProofError({ message: m(msg("Could not sign DPoP proof.")), cause });

const signWithNativeKey = (privateKey: Uint8Array, signingInput: Uint8Array) =>
  Effect.try({ try: nativeDpopKeys, catch: signError }).pipe(
    Effect.flatMap((keys) => {
      const signSync = keys?.signDpopSync;
      return typeof signSync === "function"
        ? Effect.try({ try: () => signSync(privateKey, signingInput), catch: signError })
        : Effect.tryPromise({
            try: () => keys.signDpop(privateKey, signingInput),
            catch: signError,
          });
    }),
    Effect.tap(markFirstProof),
  );

export interface LoadedDpopProofKey {
  readonly key: DpopProof.DpopProofKey;
  readonly cachedThumbprint: string | undefined;
  readonly persistMetadata: (thumbprint: string) => void;
}

/**
 * Loads the installation's DPoP proof key along with any cached JWK thumbprint and a helper to
 * persist `{ verified: true, thumbprint }` once verified so subsequent cold starts skip both
 * `dpopKeyMatchesSync` and `ExpoCrypto.digest`.
 */
export const loadOrCreateProofKeyWithMetadata = Effect.fn("dpop.loadOrCreateProofKeyWithMetadata")(
  function* (): Effect.fn.Return<LoadedDpopProofKey, CloudDpopError> {
    const { keyPair, verified, isVerified, cachedThumbprint, needsMetadataPersist } =
      yield* loadOrCreateUnverifiedKeyPair();
    const privateKey = yield* Effect.try({
      try: () => base64UrlToBytes(keyPair.privateJwk.d),
      catch: lazyCloudDpopError(() => m(msg("Could not import DPoP private key."))),
    });
    let metadataPersisted = !needsMetadataPersist;
    let pendingThumbprint: string | undefined = cachedThumbprint;

    const persistIfVerified = (thumbprint: string) => {
      if (metadataPersisted) return;
      metadataPersisted = true;
      const encoded = JSON.stringify({ ...keyPair.privateJwk, verified: true, thumbprint });
      void SecureStore.setItemAsync(DPOP_PROOF_KEY_STORAGE_KEY, encoded).catch(() => undefined);
    };

    const key: DpopProof.DpopProofKey = {
      publicJwk: keyPair.publicJwk,
      sign: (signingInput) =>
        verified.pipe(
          Effect.mapError(
            (cause) => new DpopProof.DpopProofError({ message: cause.message, cause }),
          ),
          Effect.tap(() =>
            Effect.sync(() => {
              if (pendingThumbprint) persistIfVerified(pendingThumbprint);
            }),
          ),
          Effect.andThen(signWithNativeKey(privateKey, signingInput)),
        ),
    };

    return {
      key,
      cachedThumbprint,
      persistMetadata: (thumbprint: string) => {
        pendingThumbprint = thumbprint;
        if (isVerified) {
          persistIfVerified(thumbprint);
        }
      },
    };
  },
);

/**
 * The installation's DPoP key, signing with the platform's P-256. When unverified on disk, the
 * first signature runs the saved key's match check.
 */
export const loadOrCreateProofKey = Effect.fn("dpop.loadOrCreateProofKey")(function* () {
  const loaded = yield* loadOrCreateProofKeyWithMetadata();
  return loaded.key;
});
