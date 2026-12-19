import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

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
  `);
  return db;
}
