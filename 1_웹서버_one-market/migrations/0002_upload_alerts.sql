-- 0002: 예약 업로드 + 시스템 알림

CREATE TABLE IF NOT EXISTS scheduled_posts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id  INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  creator_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  run_at      INTEGER NOT NULL,              -- 올릴 시각 (0 = 지금 바로)
  payload     TEXT NOT NULL DEFAULT '{}',    -- 글 내용(JSON)
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','canceled','failed')),
  note        TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sched_run ON scheduled_posts(status, run_at);
CREATE INDEX IF NOT EXISTS idx_sched_prof ON scheduled_posts(profile_id);

-- 알림: 채팅 알림(chat)과 시스템 알림(alert)을 한 표에서 구분
ALTER TABLE notis ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat';
ALTER TABLE notis ADD COLUMN checked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notis ADD COLUMN alert_type TEXT NOT NULL DEFAULT '';
