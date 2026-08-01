// The master keys, plural (ARCHITECTURE.md §6 "Rotating the master key").
//
// There used to be exactly one, read straight from the environment, and used to seal *everything*
// including file chunks directly. That made rotation impossible rather than merely awkward: a per-chunk
// key derived from the master and never written down (AGENTS.md §2 #6) meant changing
// `MASTER_ENCRYPTION_KEY` made every stored file and every stored Google token undecryptable at once,
// with no way to tell which of them had already been moved across.
//
// A keyring is the way out, and it is deliberately the smallest one that works:
//
//   - **One key is active.** It seals everything new, and its label is recorded as a prefix on the
//     sealed string — a pooled Drive's OAuth token, or a member's own data key (`users.data_key_sealed`,
//     `src/services/userKeys.ts`).
//   - **Retired keys stay readable.** They open what they sealed and seal nothing.
//   - **The label is not a secret and is not key material.** It names an environment entry. Nothing
//     here weakens §2 #6: the keys themselves still come only from the environment.
//
// **What this keyring no longer protects, since 2026-08-01:** file-chunk content. Each member's own data
// key (generated once at signup, sealed under this keyring, never regenerated) is what every one of
// their chunk keys derives from now — the master key never touches a chunk directly, and a chunk carries
// no key label of its own any more (there is nothing here to rotate it onto). Losing the whole database
// still leaves every chunk on Drive unreadable, same as before; what changed is *which* key a chunk's
// derivation starts from.
//
// Rotation of what this keyring *does* still cover — a pooled Drive's token, a member's data key — is an
// ordinary background job (`token-rewrap`, src/jobs/housekeeping.ts, src/services/keyRotation.ts) that
// re-seals both under the active key. It is cheap: a few short strings in Postgres, no Drive traffic and
// no chunk ever read or re-uploaded.
import { hkdfSync } from 'node:crypto';
import { config } from '@/lib/config';

const KEY_BYTES = 32;

/**
 * What a key label may look like. Restrictive on purpose: it is concatenated into the stored token
 * format below, so it must not contain the separator, and it ends up in log lines and API responses,
 * so it must not be able to carry anything interesting.
 */
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Separates the key label from the ciphertext in a sealed secret: `k2.<base64>`.
 *
 * `.` is safe as a separator because standard base64 never produces one, so a stored value either has
 * exactly one and is labelled, or has none and predates rotation.
 */
const LABEL_SEPARATOR = '.';

/**
 * What an unlabelled stored secret is assumed to have been sealed with.
 *
 * Every `google_accounts` token written before rotation existed is a bare base64 string. Rather than
 * migrate them (which would mean decrypting every token inside a schema migration), they are read as
 * belonging to this label — the same default `MASTER_ENCRYPTION_KEY_ID` takes. The first `token-rewrap`
 * pass rewrites them in the labelled form. Every `users.data_key_sealed` value, by contrast, was always
 * written through this keyring from the day the column was introduced, so there is no equivalent
 * unlabelled-legacy case for it to cover.
 */
export const LEGACY_KEY_ID = 'k1';

function decodeKey(label: string, encoded: string): Buffer {
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== KEY_BYTES) {
    // Names the label, never the value (AGENTS.md §2 #5).
    throw new Error(
      `Encryption key "${label}" must be a base64-encoded 32-byte key. Generate one with: ` +
        'node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64\'))"',
    );
  }
  return key;
}

/**
 * Parses `label:base64,label:base64`. Whitespace and empty entries are tolerated so the variable can
 * be written across lines in a hosting dashboard without becoming a boot failure.
 */
function parseRetired(raw: string): Map<string, Buffer> {
  const parsed = new Map<string, Buffer>();
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;

    const separator = trimmed.indexOf(':');
    if (separator <= 0) {
      throw new Error('MASTER_ENCRYPTION_KEYS_RETIRED must be a comma-separated list of label:base64key pairs.');
    }
    const label = trimmed.slice(0, separator).trim();
    if (!KEY_ID_PATTERN.test(label)) {
      throw new Error(`Encryption key label "${label}" must be 1-32 characters of A-Z, a-z, 0-9, _ or -.`);
    }
    if (parsed.has(label)) throw new Error(`Encryption key label "${label}" appears twice.`);
    parsed.set(label, decodeKey(label, trimmed.slice(separator + 1).trim()));
  }
  return parsed;
}

function buildKeyring(): { activeKeyId: string; keys: Map<string, Buffer> } {
  const activeKeyId = config.masterEncryptionKeyId.trim();
  if (!KEY_ID_PATTERN.test(activeKeyId)) {
    throw new Error('MASTER_ENCRYPTION_KEY_ID must be 1-32 characters of A-Z, a-z, 0-9, _ or -.');
  }

  const keys = parseRetired(config.retiredEncryptionKeys);
  if (keys.has(activeKeyId)) {
    // Refusing rather than picking one is the point: if the two disagree, one of them is opening
    // ciphertext the other sealed, and the failure would be silent corruption of the rewrap's
    // bookkeeping rather than an error (AGENTS.md §12 "fail safe").
    throw new Error(
      `MASTER_ENCRYPTION_KEY_ID "${activeKeyId}" is also listed in MASTER_ENCRYPTION_KEYS_RETIRED. ` +
        'The active key must have a label no retired key uses.',
    );
  }
  keys.set(activeKeyId, decodeKey(activeKeyId, config.masterEncryptionKey));

  return { activeKeyId, keys };
}

// Parsed once at module load so a misconfigured deployment fails at boot rather than halfway through
// somebody's upload — the property the two single-key modules had, kept.
const keyring = buildKeyring();

/** The label everything new is sealed under. */
export const ACTIVE_KEY_ID = keyring.activeKeyId;

/** Every label this process can open, active first. Safe to expose to an admin: labels aren't keys. */
export function knownKeyIds(): string[] {
  return [ACTIVE_KEY_ID, ...[...keyring.keys.keys()].filter((id) => id !== ACTIVE_KEY_ID)];
}

/**
 * The raw key for a label.
 *
 * Throws — rather than falling back to the active key — when a label is unknown. A fallback would
 * "successfully" decrypt nothing and instead produce a GCM authentication failure one layer up, which
 * reads as data corruption; this reads as the configuration mistake it is, and names the variable to
 * fix. A retired key removed from the environment while chunks still reference it lands here.
 */
export function keyFor(keyId: string): Buffer {
  const key = keyring.keys.get(keyId);
  if (!key) {
    throw new Error(
      `No encryption key labelled "${keyId}" is configured. It must stay in ` +
        'MASTER_ENCRYPTION_KEYS_RETIRED until nothing is sealed under it.',
    );
  }
  return key;
}

/**
 * Derives a purpose-bound subkey from one keyring entry.
 *
 * Centralised here so both sealing layers derive the same way from the same place: chunk content
 * (`src/lib/chunkCrypto.ts`, salted per chunk id) and stored Google tokens (`src/lib/crypto.ts`).
 * HKDF-SHA256 from stock Node `crypto` — nothing homemade (AGENTS.md §2 #9).
 */
export function deriveKey(keyId: string, salt: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', keyFor(keyId), salt, info, KEY_BYTES));
}

/** Attaches the active label to a sealed payload: `k2.<base64>`. */
export function labelSealed(base64Payload: string): string {
  return `${ACTIVE_KEY_ID}${LABEL_SEPARATOR}${base64Payload}`;
}

/**
 * Splits a stored secret back into its label and payload. An unlabelled value is read as
 * {@link LEGACY_KEY_ID} — see the note there.
 */
export function splitSealed(stored: string): { keyId: string; payload: string } {
  const separator = stored.indexOf(LABEL_SEPARATOR);
  if (separator <= 0) return { keyId: LEGACY_KEY_ID, payload: stored };
  return { keyId: stored.slice(0, separator), payload: stored.slice(separator + 1) };
}

/** Whether a stored secret is already sealed under the active key — the rewrap job's skip test. */
export function isSealedWithActiveKey(stored: string): boolean {
  return splitSealed(stored).keyId === ACTIVE_KEY_ID;
}
