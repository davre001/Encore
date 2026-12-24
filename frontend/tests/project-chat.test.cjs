// Run with node --test and Playwright installed, or set ENCORE_TEST_PLAYWRIGHT_MODULE.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require(process.env.ENCORE_TEST_PLAYWRIGHT_MODULE || "playwright");

const base = process.env.ENCORE_TEST_URL || "http://localhost:3000";
const user = { id: "user_browser_test", name: "Browser Test", email: "browser@example.test" };
const project = (id) => ({
  id, name: "Chat restoration test", videoId: null, mediaUrl: null,
  status: "draft", takeIn: 0, takeOut: 0, takeSegments: [], clips: [],
  effects: { rotate: 0, flip: false, aspect: "9:16", aiOn: false, aiPermissionMode: "ask" },
  createdAt: 1, updatedAt: 1,
});
const message = (id, role, text) => ({ id, role, text, createdAt: Date.now() });

async function fixture(t, handle) {
  const browser = await chromium.launch({ channel: process.env.ENCORE_TEST_BROWSER || "chrome", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.addInitScript((sessionUser) => {
    localStorage.setItem("encore.user", JSON.stringify(sessionUser));
    localStorage.setItem("encore.accessToken", "browser-test-token");
  }, user);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const respond = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (await handle({ request, pathname, respond })) return;
    // All APIs are intercepted: these checks never edit real projects or post videos.
    if (pathname.includes("settings")) return respond({ aiPermissionMode: "ask" });
    if (request.method() !== "GET") return respond({});
    return respond([]);
  });
  return { page, errors };
}

test("refresh restores chat before the saved project finishes loading", async (t) => {
  let releaseProject;
  const pendingProject = new Promise((resolve) => { releaseProject = resolve; });
  t.after(() => releaseProject());
  const saved = [message("saved_reply", "mind", "Latest saved conversation")];
  let historyReads = 0;
  const { page, errors } = await fixture(t, async ({ pathname, respond }) => {
    if (pathname === "/api/projects/proj_refresh") {
      await pendingProject;
      await respond(project("proj_refresh"));
      return true;
    }
    if (pathname === "/api/messages/proj_refresh") {
      historyReads++;
      await respond(saved);
      return true;
    }
  });
  for (let refresh = 0; refresh < 2; refresh++) {
    if (refresh === 0) await page.goto(`${base}/editor?project=proj_refresh`);
    else await page.reload();
    await page.getByRole("button", { name: "MIND", exact: false }).click();
    await page.getByRole("log").getByText("Latest saved conversation", { exact: true }).waitFor({ timeout: 3000 });
  }
  assert.ok(historyReads >= 2);
  assert.deepEqual(errors, []);
  releaseProject();
});

test("chat history retries a temporary API failure after refresh", async (t) => {
  let historyReads = 0;
  const { page, errors } = await fixture(t, async ({ pathname, respond }) => {
    if (pathname === "/api/projects/proj_retry") {
      await respond(project("proj_retry"));
      return true;
    }
    if (pathname === "/api/messages/proj_retry") {
      historyReads++;
      await respond(historyReads === 1 ? { detail: "Chat temporarily unavailable" } : [message("restored", "mind", "Restored after retry")], historyReads === 1 ? 503 : 200);
      return true;
    }
  });
  await page.goto(`${base}/editor?project=proj_retry`);
  await page.getByRole("button", { name: "MIND", exact: false }).click();
  await page.getByRole("log").getByText("Restored after retry", { exact: true }).waitFor({ timeout: 7000 });
  assert.ok(historyReads >= 2);
  assert.deepEqual(errors, []);
});

test("a first chat is saved to its new project and survives a late history read and refresh", async (t) => {
  let created = 0;
  let releaseHistory;
  const pendingHistory = new Promise((resolve) => { releaseHistory = resolve; });
  t.after(() => releaseHistory());
  let firstHistory = true;
  const saved = [];
  const sentThreads = [];
  const { page, errors } = await fixture(t, async ({ request, pathname, respond }) => {
    if (pathname === "/api/projects" && request.method() === "POST") {
      created++;
      await respond(project("proj_new_chat"));
      return true;
    }
    if (pathname === "/api/projects/proj_new_chat") {
      await respond(project("proj_new_chat"));
      return true;
    }
    if (pathname === "/api/messages/proj_new_chat") {
      const snapshot = [...saved];
      if (firstHistory) {
        firstHistory = false;
        await pendingHistory;
      }
      await respond(snapshot);
      return true;
    }
    if (pathname === "/api/messages" && request.method() === "POST") {
      const body = request.postDataJSON();
      sentThreads.push(body.threadId);
      const reply = message("new_reply", "mind", "New conversation reply");
      saved.push(message("new_prompt", "you", body.text), reply);
      await respond(reply);
      return true;
    }
  });
  await page.goto(`${base}/editor`);
  await page.getByRole("button", { name: "MIND", exact: false }).click();
  await page.getByRole("textbox", { name: "Ask Encore" }).fill("Hello from this new project");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("log").getByText("New conversation reply", { exact: true }).waitFor();
  releaseHistory();
  await page.waitForResponse((response) => new URL(response.url()).pathname === "/api/messages/proj_new_chat");
  assert.equal(await page.getByRole("log").getByText("New conversation reply", { exact: true }).count(), 1);
  assert.equal(created, 1);
  assert.deepEqual(sentThreads, ["proj_new_chat"]);
  assert.equal(new URL(page.url()).searchParams.get("project"), "proj_new_chat");
  await page.reload();
  await page.getByRole("button", { name: "MIND", exact: false }).click();
  await page.getByRole("log").getByText("Hello from this new project", { exact: true }).waitFor();
  await page.getByRole("log").getByText("New conversation reply", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
