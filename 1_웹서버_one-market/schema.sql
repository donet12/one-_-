-- ONE마켓 연동 데이터베이스 (Cloudflare D1)

CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  username    TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL DEFAULT '',
  role        TEXT NOT NULL CHECK (role IN ('admin','staff')),
  pw_hash     TEXT NOT NULL,
  pw_salt     TEXT NOT NULL,
  ntfy_topic  TEXT NOT NULL DEFAULT '',
  ntfy_on     INTEGER NOT NULL DEFAULT 1,
  ntfy_all    INTEGER NOT NULL DEFAULT 0,
  ntfy_remind INTEGER NOT NULL DEFAULT 5,
  last_remind_at INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- ✅ 추가: 프록시 그룹 테이블 (1개 IP = 1개 그룹)
CREATE TABLE IF NOT EXISTS proxy_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  proxy_url  TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  no         TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  staff_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  token      TEXT NOT NULL DEFAULT '',
  proxy      TEXT NOT NULL DEFAULT '',
  proxy_group_id INTEGER REFERENCES proxy_groups(id),
  state      TEXT NOT NULL DEFAULT 'out' CHECK (state IN ('in','out','sus')),
  auto_bump  INTEGER NOT NULL DEFAULT 0,
  auto_verify INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notis (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  from_name  TEXT NOT NULL DEFAULT '',
  msg        TEXT NOT NULL DEFAULT '',
  replied    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_profiles_staff ON profiles(staff_id);
CREATE INDEX IF NOT EXISTS idx_notis_profile ON notis(profile_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
