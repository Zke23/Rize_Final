const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { app } = require("../dist/app.js");
const { initializeSchema } = require("../dist/schema.js");
const { database } = require("../dist/services.js");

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

test("rejects malformed registration credentials", async () => {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "not-an-email", password: "short" }),
  });
  assert.equal(response.status, 400);
});
