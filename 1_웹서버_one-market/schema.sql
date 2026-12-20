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
  ntfy_all    INTEGER NOT NULL DEFAULT 0,   -- 대표 전용: 모든 프로필 알림 받기
  ntfy_remind INTEGER NOT NULL DEFAULT 5,   -- 답장 안 하면 몇 분마다 다시 알림 (0 = 안 함)
  last_remind_at INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  no         TEXT NOT NULL,                 -- 표시 번호 (예: 1번)
  name       TEXT NOT NULL DEFAULT '',      -- 당근 닉네임
  staff_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- 담당 직원
  token      TEXT NOT NULL DEFAULT '',      -- 당근 연동 꾸러미 (APP1~)
  proxy      TEXT NOT NULL DEFAULT '',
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
