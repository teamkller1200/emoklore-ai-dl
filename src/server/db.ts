import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function ensureColumn(
  db: DatabaseSync,
  table: string,
  column: string,
  ddl: string,
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  if (cols.some((c) => c.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

export function getSetting(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

export function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS llm_presets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      base_url TEXT NOT NULL,
      api_key_enc TEXT NOT NULL DEFAULT '',
      api_key_last4 TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL,
      sampling_json TEXT NOT NULL DEFAULT '{}',
      extra_body_json TEXT NOT NULL DEFAULT '{}',
      context_length INTEGER NOT NULL DEFAULT 262144,
      supports_tools INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS luck_rolls (
      id TEXT PRIMARY KEY,
      player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      value INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS characters (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      profile_json TEXT NOT NULL,
      abilities_json TEXT NOT NULL,
      skills_json TEXT NOT NULL,
      emotions_json TEXT NOT NULL,
      avatar_url TEXT,
      resonance_initial INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      echoes_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scenarios (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      handouts_json TEXT NOT NULL DEFAULT '{}',
      mysteries_json TEXT NOT NULL DEFAULT '[]',
      npcs_json TEXT NOT NULL DEFAULT '[]',
      custom_skills_json TEXT NOT NULL DEFAULT '[]',
      license_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      scene_title TEXT NOT NULL DEFAULT '導入',
      passphrase_hash TEXT NOT NULL,
      host_player_id TEXT NOT NULL REFERENCES players(id),
      scenario_id TEXT REFERENCES scenarios(id),
      state TEXT NOT NULL DEFAULT 'prep',
      house_rules_json TEXT NOT NULL DEFAULT '{}',
      quickstart INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_members (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      character_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
      role TEXT NOT NULL CHECK (role IN ('host', 'pl', 'spectator')),
      ng_topics TEXT NOT NULL DEFAULT '',
      joined_at TEXT NOT NULL,
      PRIMARY KEY (session_id, player_id)
    );

    CREATE TABLE IF NOT EXISTS char_state (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
      hp INTEGER NOT NULL,
      mp INTEGER NOT NULL,
      resonance_level INTEGER NOT NULL,
      conditions_json TEXT NOT NULL DEFAULT '[]',
      grit_level INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (session_id, character_id)
    );

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      visible_to TEXT,
      invalidated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE (session_id, seq)
    );

    CREATE TABLE IF NOT EXISTS memory (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('summary', 'fact', 'npc')),
      content TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS handover_codes (
      code_hash TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    -- 声の見本。audio はWAVのbase64、text はその音声の言葉。DLの声は全ルーム共通なので session_id が NULL
    CREATE TABLE IF NOT EXISTS voices (
      session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      speaker TEXT NOT NULL,
      caption TEXT NOT NULL,
      text TEXT NOT NULL,
      audio TEXT NOT NULL
    );
  `);

  ensureColumn(db, 'sessions', 'ai_config_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'scenarios', 'owner_id', 'TEXT');
  ensureColumn(db, 'scenarios', 'updated_at', 'TEXT');
  ensureColumn(db, 'scenarios', 'backgrounds_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'scenarios', 'scenes_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'memory', 'meta_json', "TEXT NOT NULL DEFAULT '{}'");

  return db;
}
