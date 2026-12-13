const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { mkdir } = require("node:fs/promises");
const { app } = require("../dist/app.js");
const { config } = require("../dist/config.js");
const { initializeSchema } = require("../dist/schema.js");
const { database } = require("../dist/services.js");
const { removeVideo } = require("../dist/video-storage.js");
const { parseVideoClassification } = require("../dist/video-moderation.js");

let server;
let baseUrl;

before(async () => {
  await initializeSchema();
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.notEqual(address, null);
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  await database.end();
});

test("health reports database availability and optional Redis status", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok",
    services: { postgres: "ok", redis: "disabled" },
  });
});

test("registration, login, and logout manage an authenticated session", async () => {
  const email = `ci-${randomUUID()}@example.com`;
  const password = "test-password-123";

  try {
    const registration = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(registration.status, 201);
    const createdSession = await registration.json();
    assert.equal(typeof createdSession.token, "string");
    assert.equal(createdSession.email, email);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    const loggedInSession = await login.json();
    assert.equal(typeof loggedInSession.token, "string");

    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { authorization: `Bearer ${loggedInSession.token}` },
    });
    assert.equal(logout.status, 204);

    const reusedSession = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { authorization: `Bearer ${loggedInSession.token}` },
    });
    assert.equal(reusedSession.status, 401);
  } finally {
    await database.query("DELETE FROM app_users WHERE email = $1", [email]);
  }
});

test("King of the Hill badges accumulate once per distinct winning video", async () => {
  const ownerEmail = `ci-${randomUUID()}@example.com`;
  const voterEmails = Array.from(
    { length: 3 },
    () => `ci-${randomUUID()}@example.com`,
  );
  const emails = [ownerEmail, ...voterEmails];
  const password = "test-password-123";
  let ownerToken;

  try {
    const registration = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password }),
    });
    assert.equal(registration.status, 201);
    ownerToken = (await registration.json()).token;

    const ownerResult = await database.query(
      "SELECT id FROM app_users WHERE email = $1",
      [ownerEmail],
    );
    const ownerId = ownerResult.rows[0].id;
    const voterIds = [];
    for (const email of voterEmails) {
      const voterId = randomUUID();
      await database.query(
        `INSERT INTO app_users (id, email, password_salt, password_hash)
         VALUES ($1, $2, 'test', 'test')`,
        [voterId, email],
      );
      voterIds.push(voterId);
    }

    const videoIds = [randomUUID(), randomUUID()];
    for (const [index, videoId] of videoIds.entries()) {
      await database.query(
        `INSERT INTO videos (id, user_id, file_name, mime_type, caption)
         VALUES ($1, $2, $3, 'video/mp4', $4)`,
        [videoId, ownerId, `badge-${videoId}.mp4`, `Badge video ${index + 1}`],
      );
    }
    for (const voterId of voterIds) {
      await database.query(
        "INSERT INTO video_nominations (user_id, video_id) VALUES ($1, $2)",
        [voterId, videoIds[0]],
      );
    }

    const authHeaders = { authorization: `Bearer ${ownerToken}` };
    const firstLeaderboard = await fetch(`${baseUrl}/api/videos/king-of-the-hill`, {
      headers: authHeaders,
    });
    assert.equal(firstLeaderboard.status, 200);
    assert.equal((await firstLeaderboard.json()).videos[0].id, videoIds[0]);

    const profileBeforeAwards = await fetch(`${baseUrl}/api/profile`, {
      headers: authHeaders,
    });
    assert.equal((await profileBeforeAwards.json()).kingOfHillBadgeCount, 1);

    await fetch(`${baseUrl}/api/videos/king-of-the-hill`, {
      headers: authHeaders,
    });
    const profileAfterRepeatedLeader = await fetch(`${baseUrl}/api/profile`, {
      headers: authHeaders,
    });
    assert.equal((await profileAfterRepeatedLeader.json()).kingOfHillBadgeCount, 1);

    await database.query(
      "UPDATE video_nominations SET video_id = $1 WHERE user_id = ANY($2::uuid[])",
      [videoIds[1], voterIds],
    );
    const secondLeaderboard = await fetch(`${baseUrl}/api/videos/king-of-the-hill`, {
      headers: authHeaders,
    });
    assert.equal(secondLeaderboard.status, 200);
    assert.equal((await secondLeaderboard.json()).videos[0].id, videoIds[1]);

    await database.query("DELETE FROM videos WHERE id = $1", [videoIds[0]]);
    const profileAfterSecondWin = await fetch(`${baseUrl}/api/profile`, {
      headers: authHeaders,
    });
    assert.equal((await profileAfterSecondWin.json()).kingOfHillBadgeCount, 2);
  } finally {
    await database.query("DELETE FROM app_users WHERE email = ANY($1::text[])", [emails]);
  }
});

test("daily top-three and King of the Hill alerts persist and can be marked read", async () => {
  const ownerEmail = `ci-${randomUUID()}@example.com`;
  const voterEmail = `ci-${randomUUID()}@example.com`;
  const emails = [ownerEmail, voterEmail];
  const password = "test-password-123";
  let ownerToken;
  let voterToken;

  try {
    const ownerRegistration = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password }),
    });
    assert.equal(ownerRegistration.status, 201);
    ownerToken = (await ownerRegistration.json()).token;

    const voterRegistration = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: voterEmail, password }),
    });
    assert.equal(voterRegistration.status, 201);
    voterToken = (await voterRegistration.json()).token;

    const ownerResult = await database.query(
      "SELECT id FROM app_users WHERE email = $1",
      [ownerEmail],
    );
    const videoId = randomUUID();
    await database.query(
      `INSERT INTO videos (id, user_id, file_name, mime_type, caption)
       VALUES ($1, $2, $3, 'video/mp4', 'Notification test clip')`,
      [videoId, ownerResult.rows[0].id, `notifications-${videoId}.mp4`],
    );

    const nominationUrl = `${baseUrl}/api/videos/${videoId}/nomination`;
    const nomination = await fetch(nominationUrl, {
      method: "PUT",
      headers: { authorization: `Bearer ${voterToken}` },
    });
    assert.equal(nomination.status, 200);

    const leaderboard = await fetch(`${baseUrl}/api/videos/daily-leaderboard`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(leaderboard.status, 200);
    assert.equal((await leaderboard.json()).videos[0].id, videoId);

    const notificationUrl = `${baseUrl}/api/notifications`;
    const firstList = await fetch(notificationUrl, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(firstList.status, 200);
    const firstResult = await firstList.json();
    assert.equal(firstResult.unreadCount, 2);
    assert.deepEqual(
      firstResult.notifications.map((notification) => notification.type).sort(),
      ["daily_top_three", "king_of_hill"],
    );

    const repeatedNomination = await fetch(nominationUrl, {
      method: "PUT",
      headers: { authorization: `Bearer ${voterToken}` },
    });
    assert.equal(repeatedNomination.status, 200);
    const repeatedList = await fetch(notificationUrl, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal((await repeatedList.json()).notifications.length, 2);

    const markRead = await fetch(`${baseUrl}/api/notifications/read`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(markRead.status, 200);
    assert.equal((await markRead.json()).updatedCount, 2);
    const readList = await fetch(notificationUrl, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const readResult = await readList.json();
    assert.equal(readResult.unreadCount, 0);
    assert.ok(readResult.notifications.every((notification) => notification.readAt));
  } finally {
    await database.query("DELETE FROM app_users WHERE email = ANY($1::text[])", [emails]);
  }
});

test("unavailable moderation keeps uploads private until an admin approves or rejects", async () => {
  const uploaderEmail = `ci-${randomUUID()}@example.com`;
  const viewerEmail = `ci-${randomUUID()}@example.com`;
  const adminEmail = `ci-${randomUUID()}@example.com`;
  const emails = [uploaderEmail, viewerEmail, adminEmail];
  const password = "test-password-123";
  const storedFiles = [];
  let uploaderToken;
  let viewerToken;
  let adminToken;

  try {
    await mkdir(config.videoUploadDir, { recursive: true });
    for (const [email, assignToken] of [
      [uploaderEmail, (token) => (uploaderToken = token)],
      [viewerEmail, (token) => (viewerToken = token)],
      [adminEmail, (token) => (adminToken = token)],
    ]) {
      const registration = await fetch(`${baseUrl}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(registration.status, 201);
      assignToken((await registration.json()).token);
    }

    await database.query("UPDATE app_users SET is_admin = TRUE WHERE email = $1", [
      adminEmail,
    ]);
    const adminProfile = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal((await adminProfile.json()).isAdmin, true);

    async function uploadPendingClip(caption) {
      const form = new FormData();
      form.append(
        "video",
        new Blob(["test clip bytes"], { type: "video/mp4" }),
        `${randomUUID()}.mp4`,
      );
      form.append("caption", caption);
      return fetch(`${baseUrl}/api/videos`, {
        method: "POST",
        headers: { authorization: `Bearer ${uploaderToken}` },
        body: form,
      });
    }

    const firstUpload = await uploadPendingClip("Needs admin review");
    assert.equal(firstUpload.status, 202);
    const firstVideo = await firstUpload.json();
    assert.equal(firstVideo.moderationStatus, "pending_review");
    assert.match(firstVideo.message, /awaiting admin review/);
    const firstFile = await database.query(
      "SELECT file_name FROM videos WHERE id = $1",
      [firstVideo.id],
    );
    storedFiles.push(firstFile.rows[0].file_name);

    const feed = await fetch(`${baseUrl}/api/videos`, {
      headers: { authorization: `Bearer ${uploaderToken}` },
    });
    assert.equal(
      (await feed.json()).videos.some((video) => video.id === firstVideo.id),
      false,
    );
    const privateStream = await fetch(
      `${baseUrl}/api/videos/${firstVideo.id}/stream`,
      { headers: { authorization: `Bearer ${viewerToken}` } },
    );
    assert.equal(privateStream.status, 404);

    const nonAdminQueue = await fetch(`${baseUrl}/api/admin/moderation/videos`, {
      headers: { authorization: `Bearer ${uploaderToken}` },
    });
    assert.equal(nonAdminQueue.status, 403);

    const adminHeaders = { authorization: `Bearer ${adminToken}` };
    const queueResponse = await fetch(`${baseUrl}/api/admin/moderation/videos`, {
      headers: adminHeaders,
    });
    assert.equal(queueResponse.status, 200);
    const queue = await queueResponse.json();
    const queuedVideo = queue.videos.find((video) => video.id === firstVideo.id);
    assert.ok(queuedVideo);
    assert.equal(queuedVideo.reason, "analysis_unavailable");

    const preview = await fetch(`${baseUrl}${queuedVideo.streamPath}`, {
      headers: adminHeaders,
    });
    assert.equal(preview.status, 200);
    assert.equal(await preview.text(), "test clip bytes");

    const approval = await fetch(
      `${baseUrl}/api/admin/moderation/videos/${firstVideo.id}`,
      {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      },
    );
    assert.equal(approval.status, 200);
    assert.equal((await approval.json()).moderationStatus, "approved");

    const publishedFeed = await fetch(`${baseUrl}/api/videos`, {
      headers: { authorization: `Bearer ${uploaderToken}` },
    });
    assert.equal(
      (await publishedFeed.json()).videos.some((video) => video.id === firstVideo.id),
      true,
    );

    const secondUpload = await uploadPendingClip("Reject this one");
    assert.equal(secondUpload.status, 202);
    const secondVideo = await secondUpload.json();
    const secondFile = await database.query(
      "SELECT file_name FROM videos WHERE id = $1",
      [secondVideo.id],
    );
    storedFiles.push(secondFile.rows[0].file_name);
    const rejection = await fetch(
      `${baseUrl}/api/admin/moderation/videos/${secondVideo.id}`,
      {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({ decision: "reject" }),
      },
    );
    assert.equal(rejection.status, 200);
    assert.equal((await rejection.json()).moderationStatus, "rejected");
    storedFiles.pop();

    const deletePublishedVideo = await fetch(
      `${baseUrl}/api/videos/${firstVideo.id}`,
      { method: "DELETE", headers: { authorization: `Bearer ${uploaderToken}` } },
    );
    assert.equal(deletePublishedVideo.status, 204);
    storedFiles.pop();
  } finally {
    for (const fileName of storedFiles) {
      await removeVideo(fileName);
    }
    await database.query("DELETE FROM app_users WHERE email = ANY($1::text[])", [emails]);
  }
});

test("wrestlers can discover, follow, and unfollow other profiles", async () => {
  const viewerEmail = `ci-${randomUUID()}@example.com`;
  const wrestlerEmail = `ci-${randomUUID()}@example.com`;
  const emails = [viewerEmail, wrestlerEmail];
  const password = "test-password-123";
  let viewerToken;
  let wrestlerToken;

  try {
    const viewerRegistration = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: viewerEmail, password }),
    });
    assert.equal(viewerRegistration.status, 201);
    viewerToken = (await viewerRegistration.json()).token;

    const wrestlerRegistration = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: wrestlerEmail, password }),
    });
    assert.equal(wrestlerRegistration.status, 201);
    wrestlerToken = (await wrestlerRegistration.json()).token;

    const savedProfile = await fetch(`${baseUrl}/api/profile`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${wrestlerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        weightClass: "125 lb",
        school: "North Test University",
        seasonRecord: "18-2",
      }),
    });
    assert.equal(savedProfile.status, 200);

    const wrestlerIdResult = await database.query(
      "SELECT id FROM app_users WHERE email = $1",
      [wrestlerEmail],
    );
    const wrestlerId = wrestlerIdResult.rows[0].id;
    const viewerIdResult = await database.query(
      "SELECT id FROM app_users WHERE email = $1",
      [viewerEmail],
    );
    const viewerId = viewerIdResult.rows[0].id;

    const search = await fetch(`${baseUrl}/api/wrestlers?search=North`, {
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(search.status, 200);
    const wrestlers = (await search.json()).wrestlers;
    const discoveredWrestler = wrestlers.find((wrestler) => wrestler.userId === wrestlerId);
    assert.ok(discoveredWrestler);
    assert.equal(discoveredWrestler.school, "North Test University");
    assert.equal(discoveredWrestler.isFollowing, false);
    assert.equal("email" in discoveredWrestler, false);
    assert.equal(wrestlers.some((wrestler) => wrestler.userId === viewerId), false);

    const followUrl = `${baseUrl}/api/wrestlers/${wrestlerId}/follow`;
    const follow = await fetch(followUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(follow.status, 200);
    const followedWrestler = (await follow.json()).wrestler;
    assert.equal(followedWrestler.isFollowing, true);
    assert.equal(followedWrestler.followerCount, 1);

    const duplicateFollow = await fetch(followUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    assert.equal((await duplicateFollow.json()).wrestler.followerCount, 1);

    const viewerProfile = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    const viewerCounts = await viewerProfile.json();
    assert.equal(viewerCounts.followingCount, 1);

    const selfFollow = await fetch(`${baseUrl}/api/wrestlers/${viewerId}/follow`, {
      method: "POST",
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(selfFollow.status, 400);

    const unfollow = await fetch(followUrl, {
      method: "DELETE",
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(unfollow.status, 200);
    assert.equal((await unfollow.json()).wrestler.isFollowing, false);

    const wrestlerProfile = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${wrestlerToken}` },
    });
    assert.equal((await wrestlerProfile.json()).followerCount, 0);
  } finally {
    await database.query("DELETE FROM app_users WHERE email = ANY($1::text[])", [emails]);
  }
});

test("blocking hides each other's profiles and clips and can be reversed", async () => {
  const blockerEmail = `ci-${randomUUID()}@example.com`;
  const blockedEmail = `ci-${randomUUID()}@example.com`;
  const ownerEmail = `ci-${randomUUID()}@example.com`;
  const emails = [blockerEmail, blockedEmail, ownerEmail];
  const password = "test-password-123";
  const tokens = [];
  const ids = [];
  const videoIds = [randomUUID(), randomUUID(), randomUUID()];

  try {
    for (const email of emails) {
      const registration = await fetch(`${baseUrl}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(registration.status, 201);
      tokens.push((await registration.json()).token);
    }

    for (const [index, token] of tokens.entries()) {
      const profile = await fetch(`${baseUrl}/api/profile`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          weightClass: "125 lb",
          school: `Block Test School ${index}`,
          seasonRecord: "18-2",
        }),
      });
      assert.equal(profile.status, 200);
    }

    for (const email of emails) {
      const user = await database.query(
        "SELECT id FROM app_users WHERE email = $1",
        [email],
      );
      ids.push(user.rows[0].id);
    }

    for (const [index, videoId] of videoIds.entries()) {
      await database.query(
        `INSERT INTO videos (id, user_id, file_name, mime_type, caption)
         VALUES ($1, $2, $3, 'video/mp4', $4)`,
        [videoId, ids[index], `block-${videoId}.mp4`, `Block test clip ${index}`],
      );
    }

    for (const [followerIndex, followedIndex] of [[0, 1], [1, 0]]) {
      const follow = await fetch(
        `${baseUrl}/api/wrestlers/${ids[followedIndex]}/follow`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${tokens[followerIndex]}` },
        },
      );
      assert.equal(follow.status, 200);
    }

    await database.query(
      `INSERT INTO video_comments (id, video_id, user_id, body)
       VALUES ($1, $2, $3, 'Blocked comment')`,
      [randomUUID(), videoIds[2], ids[1]],
    );
    await database.query(
      `INSERT INTO in_app_notifications
         (id, user_id, notification_type, video_id, video_caption, event_key)
       VALUES ($1, $2, 'daily_top_three', $3, 'Blocked clip', 'block-test')`,
      [randomUUID(), ids[0], videoIds[1]],
    );

    const block = await fetch(`${baseUrl}/api/blocks/${ids[1]}`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokens[0]}` },
    });
    assert.equal(block.status, 201);
    assert.deepEqual(await block.json(), { blocked: true });

    const selfBlock = await fetch(`${baseUrl}/api/blocks/${ids[0]}`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokens[0]}` },
    });
    assert.equal(selfBlock.status, 400);

    const blockerHeaders = { authorization: `Bearer ${tokens[0]}` };
    const blockedHeaders = { authorization: `Bearer ${tokens[1]}` };
    const blockerWrestlers = await fetch(`${baseUrl}/api/wrestlers`, {
      headers: blockerHeaders,
    });
    assert.equal(
      (await blockerWrestlers.json()).wrestlers.some(
        (wrestler) => wrestler.userId === ids[1],
      ),
      false,
    );
    const blockedWrestlers = await fetch(`${baseUrl}/api/wrestlers`, {
      headers: blockedHeaders,
    });
    assert.equal(
      (await blockedWrestlers.json()).wrestlers.some(
        (wrestler) => wrestler.userId === ids[0],
      ),
      false,
    );

    const blockerFeed = await fetch(`${baseUrl}/api/videos`, {
      headers: blockerHeaders,
    });
    assert.equal(
      (await blockerFeed.json()).videos.some((video) => video.id === videoIds[1]),
      false,
    );
    const blockedFeed = await fetch(`${baseUrl}/api/videos`, {
      headers: blockedHeaders,
    });
    assert.equal(
      (await blockedFeed.json()).videos.some((video) => video.id === videoIds[0]),
      false,
    );

    const hiddenSocial = await fetch(
      `${baseUrl}/api/videos/${videoIds[1]}/social`,
      { headers: blockerHeaders },
    );
    assert.equal(hiddenSocial.status, 404);
    const hiddenStream = await fetch(
      `${baseUrl}/api/videos/${videoIds[1]}/stream`,
      { headers: blockerHeaders },
    );
    assert.equal(hiddenStream.status, 404);
    const hiddenNomination = await fetch(
      `${baseUrl}/api/videos/${videoIds[0]}/nomination`,
      { method: "PUT", headers: blockedHeaders },
    );
    assert.equal(hiddenNomination.status, 404);
    const hiddenReaction = await fetch(
      `${baseUrl}/api/videos/${videoIds[0]}/reaction`,
      {
        method: "PUT",
        headers: {
          ...blockedHeaders,
          "content-type": "application/json",
        },
        body: JSON.stringify({ reaction: "like" }),
      },
    );
    assert.equal(hiddenReaction.status, 404);
    const hiddenCommentSubmission = await fetch(
      `${baseUrl}/api/videos/${videoIds[0]}/comments`,
      {
        method: "POST",
        headers: {
          ...blockedHeaders,
          "content-type": "application/json",
        },
        body: JSON.stringify({ text: "A blocked interaction" }),
      },
    );
    assert.equal(hiddenCommentSubmission.status, 404);
    const hiddenComment = await fetch(
      `${baseUrl}/api/videos/${videoIds[2]}/comments`,
      { headers: blockerHeaders },
    );
    assert.deepEqual((await hiddenComment.json()).comments, []);
    const hiddenNotification = await fetch(`${baseUrl}/api/notifications`, {
      headers: blockerHeaders,
    });
    assert.equal((await hiddenNotification.json()).unreadCount, 0);

    const blockedUsers = await fetch(`${baseUrl}/api/blocks`, {
      headers: blockerHeaders,
    });
    assert.equal((await blockedUsers.json()).users[0].userId, ids[1]);
    const blockerProfile = await fetch(`${baseUrl}/api/profile`, {
      headers: blockerHeaders,
    });
    const blockedProfile = await fetch(`${baseUrl}/api/profile`, {
      headers: blockedHeaders,
    });
    assert.equal((await blockerProfile.json()).followingCount, 0);
    assert.equal((await blockedProfile.json()).followingCount, 0);

    const followWhileBlocked = await fetch(
      `${baseUrl}/api/wrestlers/${ids[0]}/follow`,
      { method: "POST", headers: blockedHeaders },
    );
    assert.equal(followWhileBlocked.status, 404);

    const unblock = await fetch(`${baseUrl}/api/blocks/${ids[1]}`, {
      method: "DELETE",
      headers: blockerHeaders,
    });
    assert.equal(unblock.status, 204);
    const visibleAfterUnblock = await fetch(`${baseUrl}/api/videos`, {
      headers: blockerHeaders,
    });
    assert.equal(
      (await visibleAfterUnblock.json()).videos.some(
        (video) => video.id === videoIds[1],
      ),
      true,
    );
  } finally {
    await database.query("DELETE FROM app_users WHERE email = ANY($1::text[])", [
      emails,
    ]);
  }
});

test("rejects malformed registration credentials", async () => {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "not-an-email", password: "short" }),
  });
  assert.equal(response.status, 400);
});

test("video moderation accepts only explicit JSON classifications", () => {
  assert.equal(parseVideoClassification('{"classification":"related"}'), "related");
  assert.equal(
    parseVideoClassification('{"classification":"unrelated"}'),
    "unrelated",
  );
  assert.equal(
    parseVideoClassification('{"classification":"uncertain"}'),
    "uncertain",
  );
  assert.throws(() => parseVideoClassification('{"classification":"maybe"}'));
  assert.throws(() => parseVideoClassification("not json"));
});
