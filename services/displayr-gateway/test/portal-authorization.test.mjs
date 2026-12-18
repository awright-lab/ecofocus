import assert from "node:assert/strict";
import test from "node:test";
import { AUTHORIZATION_UNAVAILABLE } from "../../../experiments/displayr-gateway/gateway.mjs";
import { viewerKey } from "../permission-worker.mjs";
import { createPortalAuthorization } from "../portal-authorization.mjs";

const callback = new URL("https://fixture.example/api/internal/displayr/authorize");
const callbackSecret = "test-only-callback-credential-00000000";
const viewer = { email: "fixture-viewer@example.test" };
const scope = { accessToken: "fixture-access-token", companyId: "fixture-company-id", dashboardSlug: "fixture-dashboard" };
const decision = {
  userId: "fixture-viewer-id",
  sessionId: "fixture-session-id",
  expiresAt: Date.now() + 60_000,
  dashboardPath: "/Dashboard?project_id=123",
  documentIds: ["123"],
  viewerKey: viewerKey(viewer.email),
};

function fixture(...steps) {
  const requests = [];
  const logs = [];
  const authorize = createPortalAuthorization({
    callback,
    callbackSecret,
    viewers: new Map([[decision.userId, viewer]]),
    send: async (url, options) => {
      requests.push({ url, options });
      const step = steps.shift();
      assert.ok(step, "unexpected callback attempt");
      return typeof step === "function" ? step(options) : step;
    },
    logger: {
      warn: (message, details) => logs.push({ level: "warn", message, ...details }),
      info: (message, details) => logs.push({ level: "info", message, ...details }),
    },
  });
  return { authorize, requests, logs };
}

function assertSanitized(logs) {
  for (const { message, elapsedMs, attempt } of logs) {
    assert.equal(message, "[displayr-gateway] portal callback");
    assert.ok(Number.isInteger(elapsedMs) && elapsedMs >= 0 && elapsedMs <= 8200);
    assert.ok(attempt === 1 || attempt === 2);
  }
  const serialized = JSON.stringify(logs);
  for (const privateValue of [callback.href, callbackSecret, viewer.email, decision.userId, decision.sessionId, ...Object.values(scope)]) {
    assert.ok(!serialized.includes(privateValue));
  }
}

test("returns a verified mapped decision without logging secrets or retrying", async () => {
  const { authorize, requests, logs } = fixture(Response.json(decision));
  assert.deepEqual(await authorize(scope), decision);
  assert.equal(requests.length, 1);
  const [{ url, options }] = requests;
  assert.equal(url, callback);
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "manual");
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.headers["X-Ecofocus-Gateway-Authorization"], `Bearer ${callbackSecret}`);
  assert.equal(options.headers.Authorization, `Bearer ${callbackSecret}`);
  assert.deepEqual(JSON.parse(options.body), { ...scope, callbackSecret });
  assert.deepEqual(logs, []);
});

test("retries a temporary response once and returns only the newly verified decision", async () => {
  const { authorize, requests, logs } = fixture(new Response("Transient callback failure", { status: 503 }), Response.json(decision));
  assert.deepEqual(await authorize(scope), decision);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.body, requests[1].options.body);
  assert.notEqual(requests[0].options.signal, requests[1].options.signal);
  assert.deepEqual(logs.map(({ level, stage, reason, status, attempt }) => ({ level, stage, reason, status, attempt })), [
    { level: "warn", stage: "response", reason: "CALLBACK_HTTP_UNAVAILABLE", status: 503, attempt: 1 },
    { level: "info", stage: "response", reason: "CALLBACK_RECOVERED", status: 200, attempt: 2 },
  ]);
  assertSanitized(logs);
});

test("a definitive denial after a transient response stops the attempt", async () => {
  const { authorize, requests, logs } = fixture(
    new Response(null, { status: 408 }),
    new Response("Denied", { status: 403, headers: { "X-Ecofocus-Callback-Error": scope.accessToken } }),
  );
  assert.equal(await authorize(scope), null);
  assert.equal(requests.length, 2);
  assert.deepEqual(logs.map(({ status, reason }) => [status, reason]), [[408, "CALLBACK_HTTP_UNAVAILABLE"], [403, "CALLBACK_DENIED"]]);
  assertSanitized(logs);
});

test("does not retry rejected credentials, invalid scopes, unmapped viewers, rate limits or redirects", async () => {
  const cases = [
    [new Response(null, { status: 401, headers: { "X-Ecofocus-Callback-Error": "CALLBACK_CREDENTIAL_MISMATCH" } }), null, "CALLBACK_CREDENTIAL_MISMATCH"],
    [new Response(null, { status: 403 }), null, "CALLBACK_DENIED"],
    [new Response(null, { status: 400 }), null, "CALLBACK_DENIED"],
    [Response.json({ ...decision, userId: "unmapped-test-viewer" }), null, "CALLBACK_VIEWER_MAPPING_REJECTED"],
    [Response.json({ ...decision, viewerKey: "unmatched-viewer-key" }), null, "CALLBACK_VIEWER_MAPPING_REJECTED"],
    [new Response(null, { status: 429 }), AUTHORIZATION_UNAVAILABLE, "CALLBACK_RATE_LIMITED"],
    [Response.redirect("https://fixture.example/unexpected"), AUTHORIZATION_UNAVAILABLE, "CALLBACK_RESPONSE_INVALID"],
  ];
  for (const [response, expected, reason] of cases) {
    const { authorize, requests, logs } = fixture(response);
    assert.equal(await authorize(scope), expected);
    assert.equal(requests.length, 1);
    assert.deepEqual(logs.map((entry) => entry.reason), [reason]);
    assertSanitized(logs);
  }
});

test("exhausted request and response-body failures are unavailable and log fixed reasons", async () => {
  const { authorize, requests, logs } = fixture(
    () => { throw new TypeError(`Fetch failed at ${callback.href}?credential=${callbackSecret}`); },
    () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError(`Body failed for ${decision.userId}`)); },
    })),
  );
  assert.equal(await authorize(scope), AUTHORIZATION_UNAVAILABLE);
  assert.equal(requests.length, 2);
  assert.deepEqual(logs.map(({ stage, status, reason }) => [stage, status, reason]), [
    ["request", null, "CALLBACK_TRANSPORT_FAILED"],
    ["response_body", 200, "CALLBACK_BODY_READ_FAILED"],
  ]);
  assertSanitized(logs);
});

test("bounds response body reads before retrying", async () => {
  const { authorize, requests, logs } = fixture(({ signal }) => {
    const response = Response.json(decision);
    response.json = () => new Promise((_, reject) => {
      const watchdog = setTimeout(() => reject(new Error("callback body read did not time out")), 5000);
      signal.addEventListener("abort", () => {
        clearTimeout(watchdog);
        reject(signal.reason);
      }, { once: true });
    });
    return response;
  }, Response.json(decision));

  assert.deepEqual(await authorize(scope), decision);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.signal.aborted, true);
  assert.deepEqual(logs.map(({ stage, reason }) => [stage, reason]), [
    ["response_body", "CALLBACK_TIMEOUT"],
    ["response", "CALLBACK_RECOVERED"],
  ]);
  assertSanitized(logs);
});

test("two malformed success responses grant no access", async () => {
  const { authorize, requests, logs } = fixture(new Response("Unexpected HTML"), Response.json({ userId: decision.userId }));
  assert.equal(await authorize(scope), AUTHORIZATION_UNAVAILABLE);
  assert.equal(requests.length, 2);
  assert.deepEqual(logs.map(({ reason }) => reason), ["CALLBACK_RESPONSE_INVALID", "CALLBACK_RESPONSE_INVALID"]);
  assertSanitized(logs);
});
