import assert from "node:assert/strict";
import test from "node:test";

import schedulerWorker, {
  SCHEDULED_JOB_ENDPOINTS,
  runScheduledJobs,
} from "./index.ts";

const EXPECTED_JOB_ENDPOINTS = [
  "/internal/jobs/memberships/expire",
  "/internal/jobs/memberships/roles/reconcile",
  "/internal/jobs/darkroom/schedule/sweep",
  "/internal/jobs/studio/schedule/sweep",
  "/internal/jobs/darkroom/stats/sync",
  "/internal/jobs/equipment/reminders/run",
  "/internal/jobs/photographer-requests/expire",
  "/internal/jobs/event-carpools/expire",
];
const [MEMBERSHIP_EXPIRY_ENDPOINT, ...MAINTENANCE_JOB_ENDPOINTS] =
  EXPECTED_JOB_ENDPOINTS;

test("scheduler exposes the complete internal job contract", () => {
  assert.deepEqual(SCHEDULED_JOB_ENDPOINTS, EXPECTED_JOB_ENDPOINTS);
});

test("health reports the complete job count without exposing job paths", async () => {
  const response = await schedulerWorker.fetch(
    new Request("https://scheduler.example/health"),
    {},
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, {
    jobCount: EXPECTED_JOB_ENDPOINTS.length,
    ok: true,
    service: "purdue-photography-club-scheduler",
  });
  assert.equal(JSON.stringify(body).includes("/internal/jobs/"), false);
});

test("scheduler authenticates every API Worker call and sends its scheduled timestamp", async () => {
  let requests = [];
  const scheduledTime = 1_784_001_234_567;
  const env = {
    API_WORKER: {
      fetch: async (request) => {
        requests = [...requests, request];
        return Response.json({ success: true });
      },
    },
    INTERNAL_TOKEN: "test-internal-token",
  };

  const summary = await runScheduledJobs(env, {
    cron: "",
    scheduledTime,
  });

  assert.equal(summary.succeeded, EXPECTED_JOB_ENDPOINTS.length);
  assert.equal(summary.total, EXPECTED_JOB_ENDPOINTS.length);
  assert.equal(requests.length, EXPECTED_JOB_ENDPOINTS.length);
  assert.deepEqual(
    requests.map((request) => new URL(request.url).pathname),
    EXPECTED_JOB_ENDPOINTS,
  );
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(
      request.headers.get("x-pcc-internal-source"),
      "scheduler-worker",
    );
    assert.equal(request.headers.get("x-internal-token"), "test-internal-token");
    assert.equal(request.headers.get("x-pcc-scheduled-at"), String(scheduledTime));
  }
});

test("simultaneous minute and half-hour triggers each dispatch only their own jobs", async () => {
  const scheduledTime = Date.parse("2027-01-01T00:00:00Z");
  const env = {
    API_WORKER: {
      fetch: async (request) => {
        assert.equal(request.method, "POST");
        assert.equal(request.headers.get("x-internal-token"), "test-internal-token");
        assert.equal(request.headers.get("x-pcc-internal-source"), "scheduler-worker");
        assert.equal(request.headers.get("x-pcc-scheduled-at"), String(scheduledTime));
        return Response.json({ success: true });
      },
    },
    INTERNAL_TOKEN: "test-internal-token",
  };

  async function runTrigger(cron) {
    let pendingRun;
    await schedulerWorker.scheduled({ cron, scheduledTime }, env, {
      waitUntil(run) {
        pendingRun = run;
      },
    });
    assert.ok(pendingRun);
    const summary = await pendingRun;
    assert.equal(summary.failed, 0);
    return summary.results.map(({ path }) => path);
  }

  const [minutePaths, halfHourPaths] = await Promise.all([
    runTrigger("* * * * *"),
    runTrigger("*/30 * * * *"),
  ]);

  assert.deepEqual(minutePaths, [MEMBERSHIP_EXPIRY_ENDPOINT]);
  assert.deepEqual(halfHourPaths, MAINTENANCE_JOB_ENDPOINTS);
});

test("an unconfigured cron expression does not dispatch jobs", async () => {
  const env = {
    API_WORKER: { fetch: async () => assert.fail("unexpected API dispatch") },
    INTERNAL_TOKEN: "test-internal-token",
  };

  await assert.rejects(
    runScheduledJobs(env, { cron: "*/5 * * * *", scheduledTime: 1_784_001_234_567 }),
    /Unknown scheduler cron expression/,
  );
});

test("the membership expiry trigger requires its internal credentials and API binding", async () => {
  const input = { cron: "* * * * *", scheduledTime: 1_784_001_234_567 };
  await assert.rejects(
    runScheduledJobs({ INTERNAL_TOKEN: " " }, input),
    /SCHEDULER_WORKER_INTERNAL_TOKEN \(or INTERNAL_TOKEN\) is required/,
  );
  await assert.rejects(
    runScheduledJobs({ INTERNAL_TOKEN: "test-internal-token" }, input),
    /API_WORKER service binding is required/,
  );
});

test("scheduler prefers dedicated SCHEDULER_WORKER_INTERNAL_TOKEN over shared INTERNAL_TOKEN", async () => {
  const seenTokens = [];
  const env = {
    API_WORKER: {
      fetch: async (request) => {
        seenTokens.push(request.headers.get("x-internal-token"));
        return Response.json({ success: true });
      },
    },
    INTERNAL_TOKEN: "shared-legacy-token",
    SCHEDULER_WORKER_INTERNAL_TOKEN: "dedicated-scheduler-token",
  };

  const summary = await runScheduledJobs(env, {
    cron: "* * * * *",
    scheduledTime: 1_784_001_234_567,
  });

  assert.equal(summary.succeeded, 1);
  assert.deepEqual(seenTokens, ["dedicated-scheduler-token"]);
});

test("a membership expiry transport failure is recorded and the next minute can succeed", async (t) => {
  t.mock.method(console, "error", () => {});

  const scheduledTime = 1_784_001_240_000;
  const env = {
    API_WORKER: {
      fetch: async (request) => {
        if (request.headers.get("x-pcc-scheduled-at") === String(scheduledTime)) {
          throw new Error("service temporarily unreachable");
        }
        return new Response(null, { status: 204 });
      },
    },
    INTERNAL_TOKEN: "test-internal-token",
  };

  const failed = await runScheduledJobs(env, { cron: "* * * * *", scheduledTime });
  const recovered = await runScheduledJobs(env, {
    cron: "* * * * *",
    scheduledTime: scheduledTime + 60_000,
  });

  assert.equal(failed.total, 1);
  assert.equal(failed.failed, 1);
  assert.equal(failed.results[0].error, "service temporarily unreachable");
  assert.equal(failed.results[0].path, MEMBERSHIP_EXPIRY_ENDPOINT);
  assert.equal(recovered.succeeded, 1);
  assert.equal(recovered.results[0].body, null);
});

test("one failed event carpool job does not hide successful scheduled jobs", async (t) => {
  t.mock.method(console, "error", () => {});

  let requestedPaths = [];
  const env = {
    API_WORKER: {
      fetch: async (request) => {
        const path = new URL(request.url).pathname;
        requestedPaths = [...requestedPaths, path];
        if (path === "/internal/jobs/event-carpools/expire") {
          return Response.json({ error: "temporary failure" }, { status: 503 });
        }

        return Response.json({ success: true });
      },
    },
    INTERNAL_TOKEN: "test-internal-token",
  };

  const summary = await runScheduledJobs(env, {
    cron: "*/30 * * * *",
    scheduledTime: 1_784_001_234_567,
  });

  assert.deepEqual(requestedPaths, MAINTENANCE_JOB_ENDPOINTS);
  assert.equal(summary.total, MAINTENANCE_JOB_ENDPOINTS.length);
  assert.equal(summary.succeeded, MAINTENANCE_JOB_ENDPOINTS.length - 1);
  assert.equal(summary.failed, 1);
  const failedResult = summary.results.find(
    (result) => result.path === "/internal/jobs/event-carpools/expire",
  );
  assert.ok(failedResult);
  const { durationMs, ...failedResultWithoutDuration } = failedResult;
  assert.deepEqual(
    failedResultWithoutDuration,
    {
      body: { error: "temporary failure" },
      error: "HTTP 503",
      ok: false,
      path: "/internal/jobs/event-carpools/expire",
      status: 503,
    },
  );
  assert.equal(Number.isFinite(durationMs), true);
});
