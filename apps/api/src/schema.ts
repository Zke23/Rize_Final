import { database } from "./services";

export async function initializeSchema(): Promise<void> {
  await database.query(`
    CREATE TABLE IF NOT EXISTS app_users (
      id UUID PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_admin BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE app_users
      ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash CHAR(64) PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx ON auth_sessions(user_id);
    CREATE INDEX IF NOT EXISTS auth_sessions_expires_at_idx ON auth_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS wrestler_profiles (
      user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
      weight_class VARCHAR(40) NOT NULL,
      school VARCHAR(120) NOT NULL,
      season_record VARCHAR(20) NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS wrestler_follows (
      follower_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      followed_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (follower_id, followed_id),
      CHECK (follower_id <> followed_id)
    );

    CREATE INDEX IF NOT EXISTS wrestler_follows_followed_id_idx
      ON wrestler_follows(followed_id);

    CREATE TABLE IF NOT EXISTS user_blocks (
      blocker_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      blocked_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (blocker_id, blocked_id),
      CHECK (blocker_id <> blocked_id)
    );

    CREATE INDEX IF NOT EXISTS user_blocks_blocked_id_idx
      ON user_blocks(blocked_id);

    CREATE TABLE IF NOT EXISTS videos (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      caption VARCHAR(280) NOT NULL DEFAULT '',
      moderation_status VARCHAR(24) NOT NULL DEFAULT 'approved'
        CHECK (moderation_status IN ('pending_review', 'approved', 'rejected')),
      moderation_reason VARCHAR(40),
      moderated_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
      moderated_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE videos
      ADD COLUMN IF NOT EXISTS moderation_status VARCHAR(24) NOT NULL DEFAULT 'approved'
        CHECK (moderation_status IN ('pending_review', 'approved', 'rejected'));
    ALTER TABLE videos
      ADD COLUMN IF NOT EXISTS moderation_reason VARCHAR(40);
    ALTER TABLE videos
      ADD COLUMN IF NOT EXISTS moderated_by UUID REFERENCES app_users(id) ON DELETE SET NULL;
    ALTER TABLE videos
      ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ;

    CREATE INDEX IF NOT EXISTS videos_created_at_idx ON videos(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS videos_moderation_status_idx
      ON videos(moderation_status, created_at DESC);

    -- Keep award history when its source video is removed.
    CREATE TABLE IF NOT EXISTS king_of_hill_badge_awards (
      source_video_id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS king_of_hill_badge_awards_user_id_idx
      ON king_of_hill_badge_awards(user_id);

    CREATE TABLE IF NOT EXISTS in_app_notifications (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      notification_type VARCHAR(32) NOT NULL
        CHECK (notification_type IN ('daily_top_three', 'king_of_hill')),
      video_id UUID NOT NULL,
      video_caption VARCHAR(280) NOT NULL DEFAULT '',
      event_key TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ,
      UNIQUE (user_id, notification_type, video_id, event_key)
    );

    CREATE INDEX IF NOT EXISTS in_app_notifications_user_created_at_idx
      ON in_app_notifications(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS video_reactions (
      video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      reaction VARCHAR(10) NOT NULL CHECK (reaction IN ('like', 'dislike')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (video_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS video_nominations (
      user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
      video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS video_nominations_video_id_idx ON video_nominations(video_id);

    CREATE TABLE IF NOT EXISTS video_comments (
      id UUID PRIMARY KEY,
      video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      body VARCHAR(500) NOT NULL CHECK (length(trim(body)) > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS video_comments_video_created_at_idx
      ON video_comments(video_id, created_at);

    CREATE TABLE IF NOT EXISTS video_shares (
      id UUID PRIMARY KEY,
      video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS video_shares_video_id_idx ON video_shares(video_id);
  `);
}
