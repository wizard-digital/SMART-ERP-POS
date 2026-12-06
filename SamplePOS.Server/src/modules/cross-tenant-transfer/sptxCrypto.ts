/**
 * Cryptography for .sptx packages — Node `crypto` only (no custom primitives).
 *
 *  - Signing: Ed25519 over canonical JSON of the manifest.
 *  - Integrity: SHA-256 of the same canonical bytes.
 *  - Key at rest: private key (PKCS#8 DER) sealed with AES-256-GCM. The wrapping key is
 *    derived (HKDF-SHA256) from SPTX_KEY_ENCRYPTION_SECRET, a server-side secret that is
 *    never stored in any tenant database and never leaves the server.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
  type KeyObject,
} from 'crypto';
import { canonicalJsonStringify, SPTX_SIGNATURE_ALGORITHM } from '../../../../shared/cross-tenant-transfer/index.js';
import logger from '../../utils/logger.js';

const WRAP_SCHEME = 'AES-256-GCM';
const HKDF_INFO = 'samplepos.sptx.signing-key-wrap.v1';
// Ed25519 SPKI DER prefix (12 bytes) + 32-byte raw public key = 44 bytes
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

let cachedWrapKey: Buffer | null = null;
let warnedFallback = false;

function wrapKeyMaterial(): Buffer {
  if (cachedWrapKey) return cachedWrapKey;
  const explicit = process.env.SPTX_KEY_ENCRYPTION_SECRET;
  let secret: string;
  if (explicit && explicit.length >= 32) {
    secret = explicit;
  } else {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'SPTX_KEY_ENCRYPTION_SECRET (>= 32 chars) is required in production to seal partner transfer signing keys',
      );
    }
    const fallback = process.env.JWT_SECRET;
    if (!fallback || fallback.length < 32) {
      throw new Error('SPTX_KEY_ENCRYPTION_SECRET or JWT_SECRET (>= 32 chars) is required to seal signing keys');
    }
    if (!warnedFallback) {
      warnedFallback = true;
      logger.warn('SPTX_KEY_ENCRYPTION_SECRET not set — deriving signing-key wrap key from JWT_SECRET (non-production only)');
    }
    secret = fallback;
  }
  cachedWrapKey = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), HKDF_INFO, 32));
  return cachedWrapKey;
}

/** Test hook — forget the cached wrap key (used when env changes between tests). */
export function __resetSptxCryptoCache(): void {
  cachedWrapKey = null;
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Fingerprint = SHA-256 hex of the raw 32-byte Ed25519 public key. */
export function fingerprintPublicKey(publicKeyBase64: string): string {
  return sha256Hex(rawPublicKeyBytes(publicKeyBase64));
}

export function rawPublicKeyBytes(publicKeyBase64: string): Buffer {
  const raw = Buffer.from(publicKeyBase64, 'base64');
  if (raw.length !== 32) {
    throw new Error('Public key must be a base64 encoded 32-byte Ed25519 key');
  }
  return raw;
}

export function publicKeyObjectFromBase64(publicKeyBase64: string): KeyObject {
  const raw = rawPublicKeyBytes(publicKeyBase64);
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

export function isValidPublicKeyBase64(publicKeyBase64: string): boolean {
  try {
    publicKeyObjectFromBase64(publicKeyBase64.trim());
    return true;
  } catch {
    return false;
  }
}

export interface GeneratedSigningKey {
  algorithm: typeof SPTX_SIGNATURE_ALGORITHM;
  /** base64 raw 32-byte public key */
  publicKey: string;
  fingerprint: string;
  /** Sealed PKCS#8 DER: base64(iv).base64(tag).base64(ciphertext) */
  privateKeyEncrypted: string;
  encryptionScheme: typeof WRAP_SCHEME;
}

export function generateSigningKey(): GeneratedSigningKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const rawPub = spki.subarray(spki.length - 32);
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer;
  const publicKeyB64 = rawPub.toString('base64');
  return {
    algorithm: SPTX_SIGNATURE_ALGORITHM,
    publicKey: publicKeyB64,
    fingerprint: sha256Hex(rawPub),
    privateKeyEncrypted: sealPrivateKey(pkcs8),
    encryptionScheme: WRAP_SCHEME,
  };
}

export function sealPrivateKey(pkcs8Der: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', wrapKeyMaterial(), iv);
  const enc = Buffer.concat([cipher.update(pkcs8Der), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

export function unsealPrivateKey(sealed: string): KeyObject {
  const parts = sealed.split('.');
  if (parts.length !== 3) throw new Error('Sealed signing key is malformed');
  const [ivB64, tagB64, dataB64] = parts;
  const decipher = createDecipheriv('aes-256-gcm', wrapKeyMaterial(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const pkcs8 = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
  if (pkcs8.length !== 48 || !pkcs8.subarray(0, 16).equals(ED25519_PKCS8_PREFIX)) {
    throw new Error('Unsealed key is not an Ed25519 PKCS#8 key');
  }
  return createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
}

export interface SignedManifestResult {
  canonical: string;
  manifestSha256: string;
  /** base64 */
  signature: string;
}

export function signManifest(manifest: unknown, sealedPrivateKey: string): SignedManifestResult {
  const canonical = canonicalJsonStringify(manifest);
  const bytes = Buffer.from(canonical, 'utf8');
  const key = unsealPrivateKey(sealedPrivateKey);
  const signature = cryptoSign(null, bytes, key).toString('base64');
  return { canonical, manifestSha256: sha256Hex(bytes), signature };
}

export function verifyManifestSignature(manifest: unknown, signatureBase64: string, publicKeyBase64: string): boolean {
  let sig: Buffer;
  try {
    sig = Buffer.from(signatureBase64, 'base64');
  } catch {
    return false;
  }
  if (sig.length !== 64) return false;
  try {
    const key = publicKeyObjectFromBase64(publicKeyBase64);
    const bytes = Buffer.from(canonicalJsonStringify(manifest), 'utf8');
    return cryptoVerify(null, bytes, key, sig);
  } catch {
    return false;
  }
}

export function manifestHashMatches(manifest: unknown, expectedSha256Hex: string): boolean {
  const actual = sha256Hex(Buffer.from(canonicalJsonStringify(manifest), 'utf8'));
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(String(expectedSha256Hex || ''), 'hex');
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
}
