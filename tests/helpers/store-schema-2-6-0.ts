/**
 * The tables and indexes Studio 2.6.0 creates at its start, copied from that release and never changed again: the store
 * an upgrade finds, and the statements an earlier Studio runs on a store a later one has used.
 */
export const STORE_2_6_0 = {
  sqlite: `
    CREATE TABLE IF NOT EXISTS storage_meta (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS user_storage (
      user_id    TEXT NOT NULL,
      collection TEXT NOT NULL,
      data       TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, collection)
    );
    CREATE TABLE IF NOT EXISTS accounts (
      email         TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL,
      totp_secret   TEXT,
      totp_pending  TEXT,
      disabled      INTEGER NOT NULL DEFAULT 0,
      session_version INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS passkey_users (
      account_email TEXT PRIMARY KEY REFERENCES accounts(email) ON DELETE CASCADE,
      user_handle   TEXT NOT NULL UNIQUE,
      created_at    TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS passkey_credentials (
      id              TEXT PRIMARY KEY,
      credential_id   TEXT NOT NULL UNIQUE,
      account_email   TEXT NOT NULL REFERENCES passkey_users(account_email) ON DELETE CASCADE,
      public_key      TEXT NOT NULL,
      sign_count      INTEGER NOT NULL,
      transports      TEXT NOT NULL,
      backup_eligible INTEGER NOT NULL,
      backup_state    INTEGER NOT NULL,
      rp_id           TEXT NOT NULL,
      name            TEXT NOT NULL,
      created_at      TEXT NOT NULL,
      last_used_at    TEXT
    );
    CREATE INDEX IF NOT EXISTS passkey_credentials_account ON passkey_credentials (account_email);
    CREATE TABLE IF NOT EXISTS passkey_spent_challenges (
      challenge_hash TEXT PRIMARY KEY,
      expires_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS passkey_spent_challenges_expiry ON passkey_spent_challenges (expires_at);
    CREATE TABLE IF NOT EXISTS provider_set_versions (
      version    INTEGER PRIMARY KEY,
      document   TEXT NOT NULL,
      digest     TEXT NOT NULL,
      author     TEXT NOT NULL,
      action     TEXT NOT NULL,
      subject    TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS provider_set_plans (
      id           TEXT PRIMARY KEY,
      base_version INTEGER NOT NULL,
      document     TEXT NOT NULL,
      digest       TEXT NOT NULL,
      action       TEXT NOT NULL,
      subject      TEXT NOT NULL,
      report       TEXT NOT NULL,
      author       TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      expires_at   TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS provider_replicas (
      replica         TEXT PRIMARY KEY,
      running_version INTEGER,
      running_digest  TEXT,
      state           TEXT NOT NULL,
      detail          TEXT,
      booted_at       TEXT NOT NULL,
      seen_at         TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS storage_owner_claims (
      legacy_key     TEXT NOT NULL,
      issuer         TEXT NOT NULL,
      subject        TEXT NOT NULL,
      display_name   TEXT NOT NULL,
      evidence       TEXT NOT NULL,
      state          TEXT NOT NULL,
      blocked_reason TEXT,
      offered_at     TEXT NOT NULL,
      decided_at     TEXT,
      decided_by     TEXT,
      PRIMARY KEY (legacy_key, subject)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_key ON storage_owner_claims (legacy_key) WHERE state = 'moved';
    CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_subject ON storage_owner_claims (subject) WHERE state = 'moved';
  `,
  postgres: `
    CREATE TABLE IF NOT EXISTS storage_meta (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS user_storage (
      user_id    TEXT NOT NULL,
      collection TEXT NOT NULL,
      data       TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, collection)
    );
    CREATE TABLE IF NOT EXISTS accounts (
      email         TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL,
      totp_secret   TEXT,
      totp_pending  TEXT,
      disabled      INTEGER NOT NULL DEFAULT 0,
      session_version INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS passkey_users (
      account_email TEXT PRIMARY KEY REFERENCES accounts(email) ON DELETE CASCADE,
      user_handle   TEXT NOT NULL UNIQUE,
      created_at    TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS passkey_credentials (
      id              TEXT PRIMARY KEY,
      credential_id   TEXT NOT NULL UNIQUE,
      account_email   TEXT NOT NULL REFERENCES passkey_users(account_email) ON DELETE CASCADE,
      public_key      TEXT NOT NULL,
      sign_count      BIGINT NOT NULL,
      transports      TEXT NOT NULL,
      backup_eligible INTEGER NOT NULL,
      backup_state    INTEGER NOT NULL,
      rp_id           TEXT NOT NULL,
      name            TEXT NOT NULL,
      created_at      TEXT NOT NULL,
      last_used_at    TEXT
    );
    CREATE TABLE IF NOT EXISTS passkey_spent_challenges (
      challenge_hash TEXT PRIMARY KEY,
      expires_at     TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS provider_set_versions (
      version    INTEGER PRIMARY KEY,
      document   TEXT NOT NULL,
      digest     TEXT NOT NULL,
      author     TEXT NOT NULL,
      action     TEXT NOT NULL,
      subject    TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS provider_set_plans (
      id           TEXT PRIMARY KEY,
      base_version INTEGER NOT NULL,
      document     TEXT NOT NULL,
      digest       TEXT NOT NULL,
      action       TEXT NOT NULL,
      subject      TEXT NOT NULL,
      report       TEXT NOT NULL,
      author       TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      expires_at   TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS provider_replicas (
      replica         TEXT PRIMARY KEY,
      running_version INTEGER,
      running_digest  TEXT,
      state           TEXT NOT NULL,
      detail          TEXT,
      booted_at       TEXT NOT NULL,
      seen_at         TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS storage_owner_claims (
      legacy_key     TEXT NOT NULL,
      issuer         TEXT NOT NULL,
      subject        TEXT NOT NULL,
      display_name   TEXT NOT NULL,
      evidence       TEXT NOT NULL,
      state          TEXT NOT NULL,
      blocked_reason TEXT,
      offered_at     TEXT NOT NULL,
      decided_at     TEXT,
      decided_by     TEXT,
      PRIMARY KEY (legacy_key, subject)
    );
    CREATE INDEX IF NOT EXISTS passkey_credentials_account ON passkey_credentials (account_email);
    CREATE INDEX IF NOT EXISTS passkey_spent_challenges_expiry ON passkey_spent_challenges (expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_key ON storage_owner_claims (legacy_key) WHERE state = 'moved';
    CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_subject ON storage_owner_claims (subject) WHERE state = 'moved';
  `,
} as const;
