import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import cors from "cors";
import express from "express";
import type { ErrorRequestHandler, RequestHandler } from "express";
import multer from "multer";
import type { PoolClient } from "pg";
import {
  loginAccount,
  parseCredentials,
  registerAccount,
  requireAuthentication,
} from "./auth";
import { config } from "./config";
import { cache, database } from "./services";
import {
  createVideoReadStream,
  getVideoStorageUri,
  getVideoSize,
  persistVideo,
  removeVideo,
  type VideoByteRange,
} from "./video-storage";
import { analyzeVideo } from "./video-moderation";

export const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const videoExtensions: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
};

class UnsupportedVideoTypeError extends Error {}

const videoUpload = multer({
  storage: multer.diskStorage({
    destination: config.videoUploadDir,
    filename: (_request, file, callback) => {
      callback(null, `${randomUUID()}.${videoExtensions[file.mimetype]}`);
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => {
    if (!videoExtensions[file.mimetype]) {
      callback(new UnsupportedVideoTypeError("Choose an MP4 or MOV video."));
      return;
    }
    callback(null, true);
  },
});

interface Profile {
  weightClass: string;
  school: string;
  seasonRecord: string;
}

interface BadgeCountRow {
  badgeCount: number;
}

type DatabaseConnection = typeof database | PoolClient;

interface FollowCounts {
  followerCount: number;
  followingCount: number;
}

interface WrestlerSummary extends FollowCounts {
  userId: string;
  school: string;
  weightClass: string;
  seasonRecord: string;
  isFollowing: boolean;
}

interface VideoRow {
  id: string;
  caption: string;
  mimeType: string;
  createdAt: Date;
  fileName: string;
}

interface FeedVideoRow {
  id: string;
  userId: string;
  canBlock: boolean;
  caption: string;
  mimeType: string;
  createdAt: Date;
}

interface BlockedWrestlerRow {
  userId: string;
  school: string;
  weightClass: string | null;
}

type VideoReaction = "like" | "dislike";

interface VideoSocialStats {
  likeCount: number;
  dislikeCount: number;
  nominationCount: number;
  commentCount: number;
  shareCount: number;
  myReaction: VideoReaction | null;
  myNomination: string | null;
}

interface VideoSocialStatsRow {
  likeCount: string;
  dislikeCount: string;
  nominationCount: string;
  commentCount: string;
  shareCount: string;
  myReaction: VideoReaction | null;
  myNomination: string | null;
}

interface KingOfHillVideoRow {
  id: string;
  caption: string;
  nominationCount: number;
}

interface RankedVideo {
  id: string;
  userId: string;
  caption: string;
  nominationCount: number;
}

type NotificationType = "daily_top_three" | "king_of_hill";

interface NotificationRow {
  id: string;
  type: NotificationType;
  videoId: string;
  videoCaption: string;
  createdAt: Date;
  readAt: Date | null;
}

interface AdminModerationVideoRow {
  id: string;
  caption: string;
  reason: string | null;
  createdAt: Date;
  uploaderEmail: string;
}

interface UnreadNotificationCountRow {
  unreadCount: number;
}

interface VideoCommentRow {
  id: string;
  userId: string;
  canBlock: boolean;
  text: string;
  authorSchool: string;
  createdAt: Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseVideoId(value: unknown): string | null {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

function parseWrestlerId(value: unknown): string | null {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

function noBlockBetween(viewerParameter: number, userIdExpression: string): string {
  const viewerId = `$${viewerParameter}`;
  return `NOT EXISTS (
    SELECT 1
    FROM user_blocks AS blocks
    WHERE (blocks.blocker_id = ${viewerId} AND blocks.blocked_id = ${userIdExpression})
       OR (blocks.blocker_id = ${userIdExpression} AND blocks.blocked_id = ${viewerId})
  )`;
}

async function lockUserPair(
  connection: DatabaseConnection,
  firstUserId: string,
  secondUserId: string,
): Promise<boolean> {
  const result = await connection.query<{ id: string }>(
    `SELECT id
     FROM app_users
     WHERE id = ANY($1::uuid[])
     ORDER BY id
     FOR UPDATE`,
    [[firstUserId, secondUserId]],
  );
  return result.rows.length === 2;
}

const requireAdministrator: RequestHandler = async (_request, response, next) => {
  try {
    const result = await database.query<{ isAdmin: boolean }>(
      "SELECT is_admin AS \"isAdmin\" FROM app_users WHERE id = $1",
      [response.locals.userId],
    );
    if (!result.rows[0]?.isAdmin) {
      response.status(403).json({ error: "Platform administrator access required." });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
};

async function getVideoSocialStats(
  videoId: string,
  userId: string,
  connection: DatabaseConnection = database,
): Promise<VideoSocialStats | null> {
  const result = await connection.query<VideoSocialStatsRow>(
    `SELECT
       (SELECT COUNT(*) FROM video_reactions AS reactions
        WHERE reactions.video_id = videos.id AND reactions.reaction = 'like'
          AND ${noBlockBetween(2, "reactions.user_id")}) AS "likeCount",
       (SELECT COUNT(*) FROM video_reactions AS reactions
        WHERE reactions.video_id = videos.id AND reactions.reaction = 'dislike'
          AND ${noBlockBetween(2, "reactions.user_id")}) AS "dislikeCount",
       (SELECT COUNT(*) FROM video_nominations AS nominations
        WHERE nominations.video_id = videos.id
          AND ${noBlockBetween(2, "nominations.user_id")}) AS "nominationCount",
       (SELECT COUNT(*) FROM video_comments AS comments
        WHERE comments.video_id = videos.id
          AND ${noBlockBetween(2, "comments.user_id")}) AS "commentCount",
       (SELECT COUNT(*) FROM video_shares AS shares
        WHERE shares.video_id = videos.id
          AND ${noBlockBetween(2, "shares.user_id")}) AS "shareCount",
       (SELECT reaction FROM video_reactions WHERE video_id = videos.id AND user_id = $2) AS "myReaction",
       (SELECT video_id FROM video_nominations WHERE user_id = $2) AS "myNomination"
     FROM videos
     WHERE videos.id = $1
       AND videos.moderation_status = 'approved'
       AND ${noBlockBetween(2, "videos.user_id")}`,
    [videoId, userId],
  );
  const stats = result.rows[0];
  if (!stats) {
    return null;
  }
  return {
    likeCount: Number(stats.likeCount),
    dislikeCount: Number(stats.dislikeCount),
    nominationCount: Number(stats.nominationCount),
    commentCount: Number(stats.commentCount),
    shareCount: Number(stats.shareCount),
    myReaction: stats.myReaction,
    myNomination: stats.myNomination,
  };
}

function parseProfile(value: unknown): Profile | null {
  if (
    typeof value !== "object" ||
    value === null ||
    !("weightClass" in value) ||
    !("school" in value) ||
    !("seasonRecord" in value)
  ) {
    return null;
  }

  const { weightClass, school, seasonRecord } = value;
  if (
    typeof weightClass !== "string" ||
    typeof school !== "string" ||
    typeof seasonRecord !== "string"
  ) {
    return null;
  }

  const profile = {
    weightClass: weightClass.trim(),
    school: school.trim(),
    seasonRecord: seasonRecord.trim(),
  };
  if (
    profile.weightClass.length === 0 ||
    profile.weightClass.length > 40 ||
    profile.school.length === 0 ||
    profile.school.length > 120 ||
    !/^\d{1,3}-\d{1,3}(?:-\d{1,3})?$/.test(profile.seasonRecord)
  ) {
    return null;
  }

  return profile;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    error.constraint === "app_users_email_key"
  );
}

async function getDailyTopThree(
  connection: DatabaseConnection = database,
  viewerId?: string,
): Promise<RankedVideo[]> {
  const result = await connection.query<RankedVideo>(`
    SELECT
      videos.id,
      videos.user_id AS "userId",
      videos.caption,
      COUNT(video_nominations.user_id)::int AS "nominationCount"
    FROM videos
    JOIN video_nominations
      ON video_nominations.video_id = videos.id
      AND ($1::uuid IS NULL OR ${noBlockBetween(1, "video_nominations.user_id")})
    WHERE videos.moderation_status = 'approved'
      AND videos.created_at >=
        date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      AND videos.created_at <
        (date_trunc('day', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 day') AT TIME ZONE 'UTC'
      AND ($1::uuid IS NULL OR ${noBlockBetween(1, "videos.user_id")})
    GROUP BY videos.id
    ORDER BY COUNT(video_nominations.user_id) DESC, videos.created_at DESC, videos.id DESC
    LIMIT 3
  `, [viewerId ?? null]);
  return result.rows;
}

async function notifyDailyLeaderboardEntrants(
  previousTopThree: RankedVideo[],
  connection: DatabaseConnection = database,
): Promise<void> {
  const previousIds = new Set(previousTopThree.map((video) => video.id));
  const currentTopThree = await getDailyTopThree(connection);
  const entrants = currentTopThree.filter((video) => !previousIds.has(video.id));

  for (const video of entrants) {
    await connection.query(
      `INSERT INTO in_app_notifications
         (id, user_id, notification_type, video_id, video_caption, event_key)
       VALUES (
         $1,
         $2,
         'daily_top_three',
         $3,
         $4,
         to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD')
       )
       ON CONFLICT (user_id, notification_type, video_id, event_key) DO NOTHING`,
      [randomUUID(), video.userId, video.id, video.caption],
    );
  }
}

async function awardCurrentKingOfHillLeader(
  connection: DatabaseConnection = database,
): Promise<void> {
  await connection.query(
    `WITH leader AS (
       SELECT
         videos.id,
         videos.user_id,
         videos.caption
       FROM videos
       JOIN video_nominations ON video_nominations.video_id = videos.id
       WHERE videos.moderation_status = 'approved'
       GROUP BY videos.id, videos.user_id, videos.caption, videos.created_at
       ORDER BY COUNT(video_nominations.user_id) DESC, videos.created_at DESC, videos.id DESC
       LIMIT 1
     ),
     awarded AS (
       INSERT INTO king_of_hill_badge_awards (source_video_id, user_id)
       SELECT leader.id, leader.user_id
       FROM leader
       ON CONFLICT (source_video_id) DO NOTHING
       RETURNING source_video_id, user_id
     )
     INSERT INTO in_app_notifications
       (id, user_id, notification_type, video_id, video_caption, event_key)
     SELECT $1, awarded.user_id, 'king_of_hill', leader.id, leader.caption, 'all_time'
     FROM awarded
     JOIN leader ON leader.id = awarded.source_video_id
     ON CONFLICT (user_id, notification_type, video_id, event_key) DO NOTHING`,
    [randomUUID()],
  );
}

async function getKingOfHillBadgeCount(userId: string): Promise<number> {
  const result = await database.query<BadgeCountRow>(
    `SELECT COUNT(*)::int AS "badgeCount"
     FROM king_of_hill_badge_awards
     WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0].badgeCount;
}

async function getFollowCounts(userId: string): Promise<FollowCounts> {
  const result = await database.query<FollowCounts>(
    `SELECT
       (SELECT COUNT(*)::int FROM wrestler_follows WHERE followed_id = $1) AS "followerCount",
       (SELECT COUNT(*)::int FROM wrestler_follows WHERE follower_id = $1) AS "followingCount"`,
    [userId],
  );
  return result.rows[0];
}

async function getWrestlerSummary(
  wrestlerId: string,
  viewerId: string,
): Promise<WrestlerSummary | null> {
  const result = await database.query<WrestlerSummary>(
    `SELECT
       profiles.user_id AS "userId",
       profiles.school,
       profiles.weight_class AS "weightClass",
       profiles.season_record AS "seasonRecord",
       (SELECT COUNT(*)::int FROM wrestler_follows WHERE followed_id = profiles.user_id) AS "followerCount",
       (SELECT COUNT(*)::int FROM wrestler_follows WHERE follower_id = profiles.user_id) AS "followingCount",
       EXISTS (
         SELECT 1
         FROM wrestler_follows
         WHERE follower_id = $2 AND followed_id = profiles.user_id
       ) AS "isFollowing"
     FROM wrestler_profiles AS profiles
     WHERE profiles.user_id = $1
       AND ${noBlockBetween(2, "profiles.user_id")}`,
    [wrestlerId, viewerId],
  );
  return result.rows[0] ?? null;
}

app.post("/api/auth/register", async (request, response, next) => {
  const credentials = parseCredentials(request.body);
  if (!credentials) {
    response.status(400).json({
      error: "Enter a valid email and a password between 8 and 128 characters.",
    });
    return;
  }

  try {
    const session = await registerAccount(credentials);
    response.status(201).json(session);
  } catch (error) {
    if (isUniqueViolation(error)) {
      response.status(409).json({ error: "An account with that email already exists." });
      return;
    }
    next(error);
  }
});

app.post("/api/auth/login", async (request, response, next) => {
  const credentials = parseCredentials(request.body);
  if (!credentials) {
    response.status(400).json({
      error: "Enter a valid email and a password between 8 and 128 characters.",
    });
    return;
  }

  try {
    const session = await loginAccount(credentials);
    if (!session) {
      response.status(401).json({ error: "Email or password is incorrect." });
      return;
    }
    response.json(session);
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/logout", requireAuthentication, async (_request, response, next) => {
  try {
    const tokenHash: string = response.locals.sessionTokenHash;
    await database.query("DELETE FROM auth_sessions WHERE token_hash = $1", [tokenHash]);
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get("/api/profile", requireAuthentication, async (_request, response, next) => {
  try {
    const userId: string = response.locals.userId;
    await awardCurrentKingOfHillLeader();
    const result = await database.query<Profile>(
      `SELECT
         weight_class AS "weightClass",
         school,
         season_record AS "seasonRecord"
       FROM wrestler_profiles
       WHERE user_id = $1`,
      [userId],
    );
    const kingOfHillBadgeCount = await getKingOfHillBadgeCount(userId);
    const followCounts = await getFollowCounts(userId);
    const administratorResult = await database.query<{ isAdmin: boolean }>(
      "SELECT is_admin AS \"isAdmin\" FROM app_users WHERE id = $1",
      [userId],
    );
    response.json({
      profile: result.rows[0] ?? null,
      kingOfHillBadgeCount,
      isAdmin: administratorResult.rows[0].isAdmin,
      ...followCounts,
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/profile/videos", requireAuthentication, async (_request, response, next) => {
  try {
    const userId: string = response.locals.userId;
    const result = await database.query<Pick<VideoRow, "id" | "caption" | "createdAt">>(
      `SELECT
         id,
         caption,
         created_at AS "createdAt"
       FROM videos
       WHERE user_id = $1 AND moderation_status = 'approved'
       ORDER BY created_at DESC, id DESC`,
      [userId],
    );
    response.json({ videos: result.rows });
  } catch (error) {
    next(error);
  }
});

app.get(
  "/api/admin/moderation/videos",
  requireAuthentication,
  requireAdministrator,
  async (_request, response, next) => {
    try {
      const result = await database.query<AdminModerationVideoRow>(
        `SELECT
           videos.id,
           videos.caption,
           videos.moderation_reason AS reason,
           videos.created_at AS "createdAt",
           app_users.email AS "uploaderEmail"
         FROM videos
         JOIN app_users ON app_users.id = videos.user_id
         WHERE videos.moderation_status = 'pending_review'
         ORDER BY videos.created_at ASC, videos.id ASC`,
      );
      response.json({
        videos: result.rows.map((video) => ({
          ...video,
          streamPath: `/api/videos/${video.id}/stream`,
        })),
      });
    } catch (error) {
      next(error);
    }
  },
);

app.post(
  "/api/admin/moderation/videos/:id",
  requireAuthentication,
  requireAdministrator,
  async (request, response, next) => {
    const videoId = parseVideoId(request.params.id);
    if (!videoId) {
      response.status(404).json({ error: "Video not found." });
      return;
    }

    const decision = isRecord(request.body) ? request.body.decision : undefined;
    if (decision !== "approve" && decision !== "reject") {
      response.status(400).json({ error: "Choose approve or reject." });
      return;
    }

    try {
      const result = await database.query<{ fileName: string }>(
        `UPDATE videos
        SET moderation_status = $2::varchar,
            moderation_reason = CASE
              WHEN $2::varchar = 'rejected' THEN 'admin_rejected'
              ELSE NULL
            END,
             moderated_by = $3,
             moderated_at = NOW()
         WHERE id = $1 AND moderation_status = 'pending_review'
         RETURNING file_name AS "fileName"`,
        [
          videoId,
          decision === "approve" ? "approved" : "rejected",
          response.locals.userId,
        ],
      );
      const video = result.rows[0];
      if (!video) {
        response.status(404).json({ error: "Pending video not found." });
        return;
      }

      if (decision === "reject") {
        try {
          await removeVideo(video.fileName);
        } catch (cleanupError) {
          console.error("Failed to remove a rejected video:", cleanupError);
          next(cleanupError);
          return;
        }
      }
      response.json({
        id: videoId,
        moderationStatus: decision === "approve" ? "approved" : "rejected",
      });
    } catch (error) {
      next(error);
    }
  },
);

app.put("/api/profile", requireAuthentication, async (request, response, next) => {
  const profile = parseProfile(request.body);
  if (!profile) {
    response.status(400).json({
      error: "Enter a weight class, school, and season record in W-L or W-L-T format.",
    });
    return;
  }

  try {
    const userId: string = response.locals.userId;
    const result = await database.query<Profile>(
      `INSERT INTO wrestler_profiles (user_id, weight_class, school, season_record)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET
         weight_class = EXCLUDED.weight_class,
         school = EXCLUDED.school,
         season_record = EXCLUDED.season_record,
         updated_at = NOW()
       RETURNING
         weight_class AS "weightClass",
         school,
         season_record AS "seasonRecord"`,
      [userId, profile.weightClass, profile.school, profile.seasonRecord],
    );
    const kingOfHillBadgeCount = await getKingOfHillBadgeCount(userId);
    const followCounts = await getFollowCounts(userId);
    const administratorResult = await database.query<{ isAdmin: boolean }>(
      "SELECT is_admin AS \"isAdmin\" FROM app_users WHERE id = $1",
      [userId],
    );
    response.json({
      profile: result.rows[0],
      kingOfHillBadgeCount,
      isAdmin: administratorResult.rows[0].isAdmin,
      ...followCounts,
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/blocks", requireAuthentication, async (_request, response, next) => {
  try {
    const result = await database.query<BlockedWrestlerRow>(
      `SELECT
         user_blocks.blocked_id AS "userId",
         COALESCE(wrestler_profiles.school, 'Matroom user') AS school,
         wrestler_profiles.weight_class AS "weightClass"
       FROM user_blocks
       LEFT JOIN wrestler_profiles ON wrestler_profiles.user_id = user_blocks.blocked_id
       WHERE user_blocks.blocker_id = $1
       ORDER BY LOWER(COALESCE(wrestler_profiles.school, 'Matroom user')),
         user_blocks.blocked_id`,
      [response.locals.userId],
    );
    response.json({ users: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post(
  "/api/blocks/:id",
  requireAuthentication,
  async (request, response, next) => {
    const blockedId = parseWrestlerId(request.params.id);
    if (!blockedId) {
      response.status(404).json({ error: "Wrestler not found." });
      return;
    }

    const blockerId: string = response.locals.userId;
    if (blockedId === blockerId) {
      response.status(400).json({ error: "You cannot block yourself." });
      return;
    }

    let client: PoolClient | null = null;
    let transactionOpen = false;
    try {
      client = await database.connect();
      await client.query("BEGIN");
      transactionOpen = true;
      if (!(await lockUserPair(client, blockerId, blockedId))) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        response.status(404).json({ error: "Wrestler not found." });
        return;
      }

      await client.query(
        `INSERT INTO user_blocks (blocker_id, blocked_id)
         VALUES ($1, $2)
         ON CONFLICT (blocker_id, blocked_id) DO NOTHING`,
        [blockerId, blockedId],
      );
      await client.query(
        `DELETE FROM wrestler_follows
         WHERE (follower_id = $1 AND followed_id = $2)
            OR (follower_id = $2 AND followed_id = $1)`,
        [blockerId, blockedId],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      response.status(201).json({ blocked: true });
    } catch (error) {
      if (client && transactionOpen) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Failed to roll back a user block:", rollbackError);
        }
      }
      next(error);
    } finally {
      client?.release();
    }
  },
);

app.delete(
  "/api/blocks/:id",
  requireAuthentication,
  async (request, response, next) => {
    const blockedId = parseWrestlerId(request.params.id);
    if (!blockedId) {
      response.status(404).json({ error: "Wrestler not found." });
      return;
    }

    let client: PoolClient | null = null;
    let transactionOpen = false;
    try {
      client = await database.connect();
      await client.query("BEGIN");
      transactionOpen = true;
      const blockerId: string = response.locals.userId;
      if (await lockUserPair(client, blockerId, blockedId)) {
        await client.query(
          "DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2",
          [blockerId, blockedId],
        );
      }
      await client.query("COMMIT");
      transactionOpen = false;
      response.status(204).end();
    } catch (error) {
      if (client && transactionOpen) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Failed to roll back a user unblock:", rollbackError);
        }
      }
      next(error);
    } finally {
      client?.release();
    }
  },
);

app.get("/api/wrestlers", requireAuthentication, async (request, response, next) => {
  const search = request.query.search ?? "";
  if (typeof search !== "string" || search.length > 100) {
    response.status(400).json({ error: "Wrestler search must be 100 characters or fewer." });
    return;
  }

  try {
    const viewerId: string = response.locals.userId;
    const result = await database.query<WrestlerSummary>(
      `SELECT
         profiles.user_id AS "userId",
         profiles.school,
         profiles.weight_class AS "weightClass",
         profiles.season_record AS "seasonRecord",
         (SELECT COUNT(*)::int FROM wrestler_follows WHERE followed_id = profiles.user_id) AS "followerCount",
         (SELECT COUNT(*)::int FROM wrestler_follows WHERE follower_id = profiles.user_id) AS "followingCount",
         EXISTS (
           SELECT 1
           FROM wrestler_follows
           WHERE follower_id = $1 AND followed_id = profiles.user_id
         ) AS "isFollowing"
       FROM wrestler_profiles AS profiles
       WHERE profiles.user_id <> $1
         AND ${noBlockBetween(1, "profiles.user_id")}
         AND (
           $2 = ''
           OR profiles.school ILIKE '%' || $2 || '%'
           OR profiles.weight_class ILIKE '%' || $2 || '%'
         )
       ORDER BY LOWER(profiles.school), LOWER(profiles.weight_class), profiles.user_id
       LIMIT 100`,
      [viewerId, search.trim()],
    );
    response.json({ wrestlers: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/wrestlers/:id/follow", requireAuthentication, async (request, response, next) => {
  const wrestlerId = parseWrestlerId(request.params.id);
  if (!wrestlerId) {
    response.status(404).json({ error: "Wrestler not found." });
    return;
  }

  try {
    const viewerId: string = response.locals.userId;
    if (wrestlerId === viewerId) {
      response.status(400).json({ error: "You cannot follow yourself." });
      return;
    }

    const client = await database.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      if (!(await lockUserPair(client, viewerId, wrestlerId))) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        response.status(404).json({ error: "Wrestler not found." });
        return;
      }

      const block = await client.query(
        `SELECT 1
         FROM user_blocks
         WHERE (blocker_id = $1 AND blocked_id = $2)
            OR (blocker_id = $2 AND blocked_id = $1)`,
        [viewerId, wrestlerId],
      );
      if (block.rowCount !== 0) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        response.status(404).json({ error: "Wrestler not found." });
        return;
      }

      const targetProfile = await client.query(
        "SELECT 1 FROM wrestler_profiles WHERE user_id = $1",
        [wrestlerId],
      );
      if (targetProfile.rowCount === 0) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        response.status(404).json({ error: "Wrestler not found." });
        return;
      }

      await client.query(
        `INSERT INTO wrestler_follows (follower_id, followed_id)
         VALUES ($1, $2)
         ON CONFLICT (follower_id, followed_id) DO NOTHING`,
        [viewerId, wrestlerId],
      );
      await client.query("COMMIT");
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Failed to roll back a wrestler follow:", rollbackError);
        }
      }
      throw error;
    } finally {
      client.release();
    }

    const wrestler = await getWrestlerSummary(wrestlerId, viewerId);
    if (!wrestler) {
      response.status(404).json({ error: "Wrestler not found." });
      return;
    }
    response.json({ wrestler });
  } catch (error) {
    next(error);
  }
});

app.delete(
  "/api/wrestlers/:id/follow",
  requireAuthentication,
  async (request, response, next) => {
    const wrestlerId = parseWrestlerId(request.params.id);
    if (!wrestlerId) {
      response.status(404).json({ error: "Wrestler not found." });
      return;
    }

    try {
      const viewerId: string = response.locals.userId;
      if (wrestlerId === viewerId) {
        response.status(400).json({ error: "You cannot unfollow yourself." });
        return;
      }

      const existingWrestler = await getWrestlerSummary(wrestlerId, viewerId);
      if (!existingWrestler) {
        response.status(404).json({ error: "Wrestler not found." });
        return;
      }
      await database.query(
        "DELETE FROM wrestler_follows WHERE follower_id = $1 AND followed_id = $2",
        [viewerId, wrestlerId],
      );
      const wrestler = await getWrestlerSummary(wrestlerId, viewerId);
      if (!wrestler) {
        response.status(404).json({ error: "Wrestler not found." });
        return;
      }
      response.json({ wrestler });
    } catch (error) {
      next(error);
    }
  },
);

app.get("/api/notifications", requireAuthentication, async (_request, response, next) => {
  try {
    const userId: string = response.locals.userId;
    const [notifications, unreadCount] = await Promise.all([
      database.query<NotificationRow>(
        `SELECT
             in_app_notifications.id,
             in_app_notifications.notification_type AS "type",
             in_app_notifications.video_id AS "videoId",
             in_app_notifications.video_caption AS "videoCaption",
             in_app_notifications.created_at AS "createdAt",
             in_app_notifications.read_at AS "readAt"
         FROM in_app_notifications
           LEFT JOIN videos AS notification_video
             ON notification_video.id = in_app_notifications.video_id
           WHERE in_app_notifications.user_id = $1
             AND ${noBlockBetween(1, "notification_video.user_id")}
           ORDER BY in_app_notifications.created_at DESC, in_app_notifications.id DESC
         LIMIT 50`,
        [userId],
      ),
      database.query<UnreadNotificationCountRow>(
        `SELECT COUNT(*)::int AS "unreadCount"
        FROM in_app_notifications
        LEFT JOIN videos AS notification_video
          ON notification_video.id = in_app_notifications.video_id
        WHERE in_app_notifications.user_id = $1
          AND in_app_notifications.read_at IS NULL
          AND ${noBlockBetween(1, "notification_video.user_id")}`,
        [userId],
      ),
    ]);
    response.json({
      notifications: notifications.rows,
      unreadCount: unreadCount.rows[0].unreadCount,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/notifications/read", requireAuthentication, async (_request, response, next) => {
  try {
    const result = await database.query(
      `UPDATE in_app_notifications
       SET read_at = NOW()
       WHERE user_id = $1 AND read_at IS NULL`,
      [response.locals.userId],
    );
    response.json({ updatedCount: result.rowCount ?? 0 });
  } catch (error) {
    next(error);
  }
});

app.get("/api/videos", requireAuthentication, async (request, response, next) => {
  const offsetText = request.query.offset;
  const offset =
    offsetText === undefined ? 0 : typeof offsetText === "string" ? Number(offsetText) : NaN;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) {
    response.status(400).json({ error: "Video feed offset is invalid." });
    return;
  }

  try {
    const userId: string = response.locals.userId;
    const result = await database.query<FeedVideoRow>(
      `SELECT
         videos.id,
         videos.user_id AS "userId",
         (videos.user_id <> $1) AS "canBlock",
         videos.caption,
         videos.mime_type AS "mimeType",
         videos.created_at AS "createdAt"
       FROM videos
       WHERE videos.moderation_status = 'approved'
         AND ${noBlockBetween(1, "videos.user_id")}
       ORDER BY videos.created_at DESC, videos.id DESC
       LIMIT 21 OFFSET $2`,
      [userId, offset],
    );
    const hasMore = result.rows.length > 20;
    const videos = result.rows.slice(0, 20).map((video) => ({
      ...video,
      streamPath: `/api/videos/${video.id}/stream`,
    }));
    response.json({ videos, hasMore });
  } catch (error) {
    next(error);
  }
});

app.get("/api/videos/king-of-the-hill", requireAuthentication, async (_request, response, next) => {
  try {
    await awardCurrentKingOfHillLeader();
    const userId: string = response.locals.userId;
    const result = await database.query<KingOfHillVideoRow>(
      `SELECT
         videos.id,
         videos.caption,
         COUNT(video_nominations.user_id)::int AS "nominationCount"
       FROM videos
       JOIN video_nominations
         ON video_nominations.video_id = videos.id
         AND ${noBlockBetween(1, "video_nominations.user_id")}
       WHERE videos.moderation_status = 'approved'
         AND ${noBlockBetween(1, "videos.user_id")}
       GROUP BY videos.id
       ORDER BY COUNT(video_nominations.user_id) DESC, videos.created_at DESC, videos.id DESC
       LIMIT 3`,
      [userId],
    );
    response.json({ videos: result.rows });
  } catch (error) {
    next(error);
  }
});

app.get("/api/videos/daily-leaderboard", requireAuthentication, async (_request, response, next) => {
  try {
    const videos = await getDailyTopThree(database, response.locals.userId);
    response.json({
      videos: videos.map(({ id, caption, nominationCount }) => ({
        id,
        caption,
        nominationCount,
      })),
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/videos/:id/social", requireAuthentication, async (request, response, next) => {
  const videoId = parseVideoId(request.params.id);
  if (!videoId) {
    response.status(404).json({ error: "Video not found." });
    return;
  }

  try {
    const stats = await getVideoSocialStats(videoId, response.locals.userId);
    if (!stats) {
      response.status(404).json({ error: "Video not found." });
      return;
    }
    response.json(stats);
  } catch (error) {
    next(error);
  }
});

app.put("/api/videos/:id/nomination", requireAuthentication, async (request, response, next) => {
  const videoId = parseVideoId(request.params.id);
  if (!videoId) {
    response.status(404).json({ error: "Video not found." });
    return;
  }

  const client = await database.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    const userId: string = response.locals.userId;
    const previousDailyTopThree = await getDailyTopThree(client);
    const result = await client.query(
      `INSERT INTO video_nominations (user_id, video_id)
       SELECT $1, videos.id
       FROM videos
       WHERE videos.id = $2
         AND videos.moderation_status = 'approved'
         AND ${noBlockBetween(1, "videos.user_id")}
       ON CONFLICT (user_id) DO UPDATE SET
         video_id = EXCLUDED.video_id,
         updated_at = NOW()
       RETURNING video_id`,
      [userId, videoId],
    );
    if (result.rowCount === 0) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      response.status(404).json({ error: "Video not found." });
      return;
    }

    await notifyDailyLeaderboardEntrants(previousDailyTopThree, client);
    await awardCurrentKingOfHillLeader(client);
    const stats = await getVideoSocialStats(videoId, userId, client);
    if (!stats) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      response.status(404).json({ error: "Video not found." });
      return;
    }
    await client.query("COMMIT");
    transactionOpen = false;
    response.json(stats);
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Failed to roll back a video nomination:", rollbackError);
      }
    }
    next(error);
  } finally {
    client.release();
  }
});

app.put("/api/videos/:id/reaction", requireAuthentication, async (request, response, next) => {
  const videoId = parseVideoId(request.params.id);
  if (!videoId) {
    response.status(404).json({ error: "Video not found." });
    return;
  }

  const reaction = isRecord(request.body) ? request.body.reaction : undefined;
  if (reaction !== null && reaction !== "like" && reaction !== "dislike") {
    response.status(400).json({ error: "Choose like, dislike, or no reaction." });
    return;
  }

  try {
    const userId: string = response.locals.userId;
    const video = await database.query(
      `SELECT 1
       FROM videos
       WHERE id = $1
         AND moderation_status = 'approved'
         AND ${noBlockBetween(2, "videos.user_id")}`,
      [videoId, userId],
    );
    if (video.rowCount === 0) {
      response.status(404).json({ error: "Video not found." });
      return;
    }

    if (reaction === null) {
      await database.query(
        "DELETE FROM video_reactions WHERE video_id = $1 AND user_id = $2",
        [videoId, userId],
      );
    } else {
      await database.query(
        `INSERT INTO video_reactions (video_id, user_id, reaction)
         VALUES ($1, $2, $3)
         ON CONFLICT (video_id, user_id) DO UPDATE SET
           reaction = EXCLUDED.reaction,
           created_at = NOW()`,
        [videoId, userId, reaction],
      );
    }

    const stats = await getVideoSocialStats(videoId, userId);
    if (!stats) {
      response.status(404).json({ error: "Video not found." });
      return;
    }
    response.json(stats);
  } catch (error) {
    next(error);
  }
});

app.get("/api/videos/:id/comments", requireAuthentication, async (request, response, next) => {
  const videoId = parseVideoId(request.params.id);
  if (!videoId) {
    response.status(404).json({ error: "Video not found." });
    return;
  }

  try {
    const userId: string = response.locals.userId;
    const video = await database.query(
      `SELECT 1
       FROM videos
       WHERE id = $1
         AND moderation_status = 'approved'
         AND ${noBlockBetween(2, "videos.user_id")}`,
      [videoId, userId],
    );
    if (video.rowCount === 0) {
      response.status(404).json({ error: "Video not found." });
      return;
    }

    const result = await database.query<VideoCommentRow>(
      `SELECT
         comments.id,
         comments.user_id AS "userId",
         (comments.user_id <> $2) AS "canBlock",
         comments.body AS "text",
         COALESCE(wrestler_profiles.school, 'Matroom wrestler') AS "authorSchool",
         comments.created_at AS "createdAt"
       FROM video_comments AS comments
       LEFT JOIN wrestler_profiles ON wrestler_profiles.user_id = comments.user_id
       WHERE comments.video_id = $1
         AND ${noBlockBetween(2, "comments.user_id")}
       ORDER BY comments.created_at DESC
       LIMIT 100`,
      [videoId, userId],
    );
    response.json({ comments: result.rows.reverse() });
  } catch (error) {
    next(error);
  }
});

app.post("/api/videos/:id/comments", requireAuthentication, async (request, response, next) => {
  const videoId = parseVideoId(request.params.id);
  if (!videoId) {
    response.status(404).json({ error: "Video not found." });
    return;
  }

  const text =
    isRecord(request.body) && typeof request.body.text === "string"
      ? request.body.text.trim()
      : "";
  if (text.length === 0 || text.length > 500) {
    response.status(400).json({ error: "Comments must be between 1 and 500 characters." });
    return;
  }

  try {
    const result = await database.query<VideoCommentRow>(
      `WITH inserted AS (
         INSERT INTO video_comments (id, video_id, user_id, body)
         SELECT $1, videos.id, $3, $4
         FROM videos
         WHERE videos.id = $2
           AND videos.moderation_status = 'approved'
           AND ${noBlockBetween(3, "videos.user_id")}
         RETURNING id, user_id, body, created_at
       )
       SELECT
         inserted.id,
         inserted.user_id AS "userId",
         (inserted.user_id <> $5) AS "canBlock",
         inserted.body AS "text",
         COALESCE(wrestler_profiles.school, 'Matroom wrestler') AS "authorSchool",
         inserted.created_at AS "createdAt"
       FROM inserted
       LEFT JOIN wrestler_profiles ON wrestler_profiles.user_id = inserted.user_id`,
      [randomUUID(), videoId, response.locals.userId, text, response.locals.userId],
    );
    const comment = result.rows[0];
    if (!comment) {
      response.status(404).json({ error: "Video not found." });
      return;
    }
    response.status(201).json({ comment });
  } catch (error) {
    next(error);
  }
});

app.post("/api/videos/:id/shares", requireAuthentication, async (request, response, next) => {
  const videoId = parseVideoId(request.params.id);
  if (!videoId) {
    response.status(404).json({ error: "Video not found." });
    return;
  }

  try {
    const result = await database.query(
      `INSERT INTO video_shares (id, video_id, user_id)
       SELECT $1, videos.id, $3
       FROM videos
       WHERE videos.id = $2
         AND videos.moderation_status = 'approved'
         AND ${noBlockBetween(3, "videos.user_id")}
       RETURNING id`,
      [randomUUID(), videoId, response.locals.userId],
    );
    if (result.rowCount === 0) {
      response.status(404).json({ error: "Video not found." });
      return;
    }

    const stats = await getVideoSocialStats(videoId, response.locals.userId);
    if (!stats) {
      response.status(404).json({ error: "Video not found." });
      return;
    }
    response.status(201).json({ shareCount: stats.shareCount });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/videos/:id", requireAuthentication, async (request, response, next) => {
  const videoId = parseVideoId(request.params.id);
  if (!videoId) {
    response.status(404).json({ error: "Video not found." });
    return;
  }

  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const previousDailyTopThree = await getDailyTopThree(client);
    const result = await client.query<{ fileName: string }>(
      `DELETE FROM videos
       WHERE id = $1 AND user_id = $2
       RETURNING file_name AS "fileName"`,
      [videoId, response.locals.userId],
    );
    const video = result.rows[0];
    if (!video) {
      await client.query("ROLLBACK");
      response.status(404).json({ error: "Video not found." });
      return;
    }

    await notifyDailyLeaderboardEntrants(previousDailyTopThree, client);
    await awardCurrentKingOfHillLeader(client);
    await removeVideo(video.fileName);
    await client.query("COMMIT");
    response.status(204).end();
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
});

app.post(
  "/api/videos",
  requireAuthentication,
  videoUpload.single("video"),
  async (request, response, next) => {
    const file = request.file;
    if (!file) {
      response.status(400).json({ error: "Choose a video to upload." });
      return;
    }

    const caption =
      typeof request.body.caption === "string" ? request.body.caption.trim() : "";
    if (caption.length > 280) {
      try {
        await unlink(file.path);
      } catch (error) {
        console.error("Failed to remove a video with an invalid caption:", error);
      }
      response.status(400).json({ error: "Captions must be 280 characters or fewer." });
      return;
    }

    const id = randomUUID();
    try {
      await persistVideo(file.path, file.filename, file.mimetype);
      let classification: "related" | "unrelated" | "uncertain";
      let moderationReason: "uncertain" | "analysis_unavailable" | null = null;
      try {
        classification = await analyzeVideo(
          getVideoStorageUri(file.filename),
          file.mimetype,
          caption,
        );
        if (classification === "uncertain") {
          moderationReason = "uncertain";
        }
      } catch (moderationError) {
        console.warn(
          "Video moderation is unavailable; keeping the upload pending:",
          moderationError,
        );
        classification = "uncertain";
        moderationReason = "analysis_unavailable";
      }

      if (classification === "unrelated") {
        await removeVideo(file.filename);
        response.status(422).json({
          error: "This clip appears unrelated to the wrestling community and was not published.",
        });
        return;
      }

      const moderationStatus = classification === "related" ? "approved" : "pending_review";
      const result = await database.query<VideoRow>(
        `INSERT INTO videos (
           id, user_id, file_name, mime_type, caption, moderation_status, moderation_reason
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING
           id,
           caption,
           mime_type AS "mimeType",
           created_at AS "createdAt",
           file_name AS "fileName"`,
        [
          id,
          response.locals.userId,
          file.filename,
          file.mimetype,
          caption,
          moderationStatus,
          moderationReason,
        ],
      );
      if (moderationStatus === "pending_review") {
        response.status(202).json({
          id,
          moderationStatus,
          message: "Your clip is awaiting admin review before it appears in the feed.",
        });
        return;
      }

      const video = result.rows[0];
      response.status(201).json({
        id: video.id,
        caption: video.caption,
        mimeType: video.mimeType,
        createdAt: video.createdAt,
        streamPath: `/api/videos/${id}/stream`,
      });
    } catch (error) {
      try {
        await removeVideo(file.filename);
      } catch (cleanupError) {
        console.error("Failed to remove an unrecorded video:", cleanupError);
      }
      try {
        await unlink(file.path);
      } catch (cleanupError) {
        if (
          typeof cleanupError !== "object" ||
          cleanupError === null ||
          !("code" in cleanupError) ||
          cleanupError.code !== "ENOENT"
        ) {
          console.error("Failed to remove a temporary video upload:", cleanupError);
        }
      }
      next(error);
    }
  },
);

app.get("/api/videos/:id/stream", requireAuthentication, async (request, response, next) => {
  const videoId = parseVideoId(request.params.id);
  if (!videoId) {
    response.status(404).json({ error: "Video not found." });
    return;
  }

  try {
    const result = await database.query<{ fileName: string; mimeType: string }>(
      `SELECT file_name AS "fileName", mime_type AS "mimeType"
       FROM videos
       WHERE id = $1
         AND (
           (
             moderation_status = 'approved'
             AND ${noBlockBetween(2, "videos.user_id")}
           )
           OR (moderation_status = 'pending_review' AND user_id = $2)
           OR EXISTS (SELECT 1 FROM app_users WHERE id = $2 AND is_admin)
         )`,
      [videoId, response.locals.userId],
    );
    const video = result.rows[0];
    if (!video) {
      response.status(404).json({ error: "Video not found." });
      return;
    }

    const size = await getVideoSize(video.fileName);
    if (size === null) {
      response.status(404).json({ error: "Video file not found." });
      return;
    }

    const range = parseVideoRange(request.header("range"), size);
    if (range === undefined) {
      response.setHeader("Content-Range", `bytes */${size}`);
      response.status(416).end();
      return;
    }

    response.type(video.mimeType);
    response.setHeader("Accept-Ranges", "bytes");
    if (range) {
      response.status(206);
      response.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
      response.setHeader("Content-Length", range.end - range.start + 1);
    } else {
      response.setHeader("Content-Length", size);
    }

    const stream = createVideoReadStream(video.fileName, range ?? undefined);
    stream.on("error", next);
    stream.pipe(response);
  } catch (error) {
    next(error);
  }
});

function parseVideoRange(
  header: string | undefined,
  size: number,
): VideoByteRange | null | undefined {
  if (!header || !header.startsWith("bytes=")) {
    return null;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || size === 0 || (!match[1] && !match[2])) {
    return undefined;
  }

  const requestedStart = match[1] ? Number(match[1]) : null;
  const requestedEnd = match[2] ? Number(match[2]) : null;
  if (
    (requestedStart !== null && !Number.isSafeInteger(requestedStart)) ||
    (requestedEnd !== null && !Number.isSafeInteger(requestedEnd))
  ) {
    return undefined;
  }

  if (requestedStart === null) {
    if (requestedEnd === null || requestedEnd === 0) {
      return undefined;
    }
    return { start: Math.max(0, size - requestedEnd), end: size - 1 };
  }

  if (requestedStart >= size || (requestedEnd !== null && requestedEnd < requestedStart)) {
    return undefined;
  }
  return { start: requestedStart, end: Math.min(requestedEnd ?? size - 1, size - 1) };
}

app.get("/api/health", async (_request, response) => {
  const [postgresResult, redisResult] = await Promise.allSettled([
    database.query("SELECT 1"),
    cache ? cache.ping() : Promise.resolve("disabled"),
  ]);
  const services = {
    postgres: postgresResult.status === "fulfilled" ? "ok" : "unavailable",
    redis: cache ? (redisResult.status === "fulfilled" ? "ok" : "unavailable") : "disabled",
  };
  const healthy =
    postgresResult.status === "fulfilled" && (!cache || redisResult.status === "fulfilled");

  if (!healthy) {
    if (postgresResult.status === "rejected") {
      console.error("PostgreSQL health check failed:", postgresResult.reason);
    }
    if (cache && redisResult.status === "rejected") {
      console.error("Redis health check failed:", redisResult.reason);
    }
  }

  response.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "unavailable",
    services,
  });
});

app.use((_request, response) => {
  response.status(404).json({ error: "Not found" });
});

const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  if (error instanceof UnsupportedVideoTypeError) {
    response.status(415).json({ error: error.message });
    return;
  }
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    response.status(status).json({
      error: status === 413 ? "Videos must be 100 MB or smaller." : "The video upload is invalid.",
    });
    return;
  }
  if (response.headersSent) {
    next(error);
    return;
  }
  console.error("API request failed:", error);
  response.status(500).json({ error: "Internal server error" });
};

app.use(errorHandler);
