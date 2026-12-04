-- DutchDate D1 (SQLite) Schema

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  member_a_name TEXT NOT NULL DEFAULT '自分',
  member_b_name TEXT NOT NULL DEFAULT 'パートナー',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('open', 'settled')),
  total_spent INTEGER NOT NULL DEFAULT 0,
  paid_by_a INTEGER NOT NULL DEFAULT 0,
  paid_by_b INTEGER NOT NULL DEFAULT 0,
  net_a INTEGER NOT NULL DEFAULT 0,
  entry_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  settlement_id TEXT NOT NULL REFERENCES settlements(id) ON DELETE CASCADE,
  payer TEXT NOT NULL CHECK (payer IN ('A', 'B')),
  target TEXT NOT NULL CHECK (target IN ('both', 'A', 'B')),
  title TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_settlements_room_status
  ON settlements(room_id, status, settled_at DESC);

CREATE INDEX IF NOT EXISTS idx_entries_settlement_created
  ON entries(settlement_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_entries_room
  ON entries(room_id);
