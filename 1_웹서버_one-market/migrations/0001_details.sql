-- 001: 프로필 상세(온도·동네·판매글·피드), 채팅 보낸 말, 메모, 공용 설정
ALTER TABLE profiles ADD COLUMN data TEXT NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN memo TEXT NOT NULL DEFAULT '';
ALTER TABLE notis ADD COLUMN me INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_notis_chat ON notis(profile_id, from_name, id);
