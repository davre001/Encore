// Run with node --test and Playwright installed, or set ENCORE_TEST_PLAYWRIGHT_MODULE.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require(process.env.ENCORE_TEST_PLAYWRIGHT_MODULE || "playwright");

const base = process.env.ENCORE_TEST_URL || "http://localhost:3000";
const user = { id: "user_draft_test", name: "Draft Test", email: "draft@example.test" };
const draftKey = `encore.editorDraft.v1.${user.id}`;
const sampleProject = (id = "proj_draft") => ({
  id, name: "My existing project", videoId: null, mediaUrl: null,
  status: "draft", takeIn: 3, takeOut: 20, playhead: 7,
  takeSegments: [], clips: [],
  effects: { rotate: 90, flip: true, aspect: "4:5", aiOn: false, aiPermissionMode: "ask", compareOn: false, captionTracks: [] },
  createdAt: 1, updatedAt: 1,
});
const draftPointer = (projectId = "proj_draft") => ({ version: 1, projectId, name: "My existing project", savedAt: Date.now() });

async function fixture(t, options = {}) {
  const browser = await chromium.launch({ channel: process.env.ENCORE_TEST_BROWSER || "chrome", headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.addInitScript(({ sessionUser, initialDraft, otherDraft }) => {
    if (!localStorage.getItem("encore.user")) {
      localStorage.setItem("encore.user", JSON.stringify(sessionUser));
      localStorage.setItem("encore.accessToken", "draft-test-token");
      if (initialDraft) localStorage.setItem(`encore.editorDraft.v1.${sessionUser.id}`, JSON.stringify(initialDraft));
      if (otherDraft) localStorage.setItem("encore.editorDraft.v1.other_user", JSON.stringify(otherDraft));
    }
  }, { sessionUser: user, initialDraft: options.initialDraft, otherDraft: options.otherDraft });
  const page = await context.newPage();
  const errors = [];
  const writes = [];
  const deletes = [];
  const projects = new Map(options.missing ? [] : [["proj_draft", options.project || sampleProject()]]);
  const history = [{ id: "msg_saved", role: "mind", text: "Your project conversation is still here", createdAt: 1 }];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const respond = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (options.handle && await options.handle({ request, pathname, respond })) return;
    if (pathname === "/api/projects" && request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push(body);
      if (options.failSave) return respond({ detail: "Draft save failed" }, 503);
      const id = body.id || "proj_new_draft";
      const saved = { ...sampleProject(id), ...body, id, updatedAt: Date.now() };
      projects.set(id, saved);
      return respond(saved);
    }
    if (pathname.startsWith("/api/projects/")) {
      const id = pathname.split("/").at(-1);
      if (request.method() === "DELETE") { deletes.push(id); return respond({}); }
      const saved = projects.get(id);
      if (!saved) return respond({ detail: "Project not found" }, 404);
      if (request.method() !== "GET") projects.set(id, { ...saved, ...request.postDataJSON() });
      return respond(projects.get(id));
    }
    if (pathname === "/api/projects") return respond([...projects.values()]);
    if (pathname.startsWith("/api/messages/")) return respond(pathname.endsWith("/proj_draft") ? history : []);
    if (pathname.includes("settings")) return respond({ aiPermissionMode: "ask" });
    // Every API is intercepted. The checks never change real projects or upload videos.
    return respond(request.method() === "GET" ? [] : {});
  });
  return { page, projects, writes, deletes, errors };
}

async function backToEditor(page) {
  await page.getByRole("link", { name: "Editor", exact: true }).click();
  await page.getByRole("dialog", { name: "You have a new saved draft", exact: true }).waitFor();
}

test("save draft goes Home and Continue restores the same project, edits, and conversation", async (t) => {
  const { page, writes, errors } = await fixture(t);
  await page.goto(`${base}/editor?project=proj_draft`);
  await page.getByRole("button", { name: "My existing project", exact: true }).waitFor();
  await page.getByRole("combobox", { name: "Aspect ratio" }).selectOption("1:1");
  await page.getByRole("button", { name: "Back to Home", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "Leave this project?", exact: true });
  await leave.getByRole("button", { name: "Save as draft", exact: true }).click();
  await page.waitForURL(`${base}/home`);
  assert.equal(writes.at(-1).id, "proj_draft");
  assert.equal(writes.at(-1).effects.aspect, "1:1");
  assert.equal(writes.at(-1).effects.flip, true);
  assert.equal(writes.at(-1).effects.rotate, 90);
  assert.equal(writes.at(-1).playhead, 7);
  assert.equal(writes.at(-1).takeIn, 3);
  await backToEditor(page);
  await page.getByRole("dialog", { name: "You have a new saved draft" }).getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "My existing project", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("project"), "proj_draft");
  assert.equal(await page.getByRole("combobox", { name: "Aspect ratio" }).inputValue(), "1:1");
  await page.getByRole("button", { name: "MIND", exact: false }).click();
  await page.getByRole("log").getByText("Your project conversation is still here").waitFor();
  await page.reload();
  await page.getByRole("button", { name: "MIND", exact: false }).click();
  await page.getByRole("log").getByText("Your project conversation is still here").waitFor();
  assert.deepEqual(errors, []);
});

test("browser Back asks for confirmation and Quit Project returns Home without creating a draft", async (t) => {
  const { page, writes, projects, errors } = await fixture(t);
  await page.goto(`${base}/home`);
  await page.goto(`${base}/editor?project=proj_draft`);
  await page.getByRole("button", { name: "My existing project", exact: true }).waitFor();
  await page.evaluate(() => window.history.back());
  const leave = page.getByRole("dialog", { name: "Leave this project?" });
  await leave.waitFor();
  assert.equal(new URL(page.url()).pathname, "/editor");
  assert.equal(new URL(page.url()).searchParams.get("project"), "proj_draft");
  await page.keyboard.press("Escape");
  await leave.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).pathname, "/editor");
  await page.evaluate(() => window.history.back());
  await leave.getByRole("button", { name: "Quit Project", exact: true }).click();
  await page.waitForURL(`${base}/home`);
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), draftKey), null);
  assert.equal(writes.length, 0);
  assert.ok(projects.has("proj_draft"));
  assert.deepEqual(errors, []);
});

test("Start a new project opens a fresh editor and keeps the saved project in History", async (t) => {
  const { page, projects, deletes, errors } = await fixture(t, { initialDraft: draftPointer() });
  await page.goto(`${base}/editor`);
  const resume = page.getByRole("dialog", { name: "You have a new saved draft" });
  await resume.waitFor();
  await page.keyboard.press("Tab");
  assert.ok(await page.evaluate(() => document.querySelector("dialog[open]").contains(document.activeElement)));
  await resume.getByRole("button", { name: "Start a new project", exact: true }).click();
  await resume.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Untitled", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("project"), null);
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), draftKey), null);
  assert.ok(projects.has("proj_draft"));
  assert.deepEqual(deletes, []);
  assert.deepEqual(errors, []);
});

test("a failed save keeps the editor and confirmation open until retry succeeds", async (t) => {
  const options = { failSave: true };
  const { page, errors } = await fixture(t, options);
  await page.goto(`${base}/editor?project=proj_draft`);
  await page.getByRole("button", { name: "My existing project", exact: true }).waitFor();
  await page.getByRole("button", { name: "Back to Home", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "Leave this project?" });
  await leave.getByRole("button", { name: "Save as draft", exact: true }).click();
  await leave.getByRole("alert").waitFor();
  assert.equal(new URL(page.url()).pathname, "/editor");
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), draftKey), null);
  options.failSave = false;
  await leave.getByRole("button", { name: "Save as draft", exact: true }).click();
  await page.waitForURL(`${base}/home`);
  assert.deepEqual(errors, []);
});

test("a missing draft can be dismissed by starting a new project", async (t) => {
  const { page, errors } = await fixture(t, { initialDraft: draftPointer(), missing: true });
  await page.goto(`${base}/editor`);
  const resume = page.getByRole("dialog", { name: "You have a new saved draft" });
  await resume.getByRole("button", { name: "Continue", exact: true }).click();
  await resume.getByRole("alert").getByText("This draft is no longer available. Start a new project.").waitFor();
  await resume.getByRole("button", { name: "Start a new project", exact: true }).click();
  await resume.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), draftKey), null);
  assert.deepEqual(errors, []);
});

test("another user's saved draft never prompts in this user's editor", async (t) => {
  const { page, errors } = await fixture(t, { otherDraft: draftPointer() });
  await page.goto(`${base}/editor`);
  await page.getByRole("button", { name: "Untitled", exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog", { name: "You have a new saved draft" }).count(), 0);
  assert.deepEqual(errors, []);
});

test("Save as draft waits for project restoration rather than overwriting unloaded edits", async (t) => {
  let releaseProject;
  const pending = new Promise((resolve) => { releaseProject = resolve; });
  t.after(() => releaseProject());
  const { page, writes, errors } = await fixture(t, { handle: async ({ pathname, respond }) => {
    if (pathname !== "/api/projects/proj_draft") return false;
    await pending;
    await respond(sampleProject());
    return true;
  } });
  await page.goto(`${base}/editor?project=proj_draft`);
  await page.getByRole("button", { name: "Back to Home", exact: true }).click();
  const save = page.getByRole("dialog", { name: "Leave this project?" }).getByRole("button", { name: "Save as draft", exact: true });
  assert.equal(await save.isDisabled(), true);
  assert.equal(writes.length, 0);
  releaseProject();
  await page.waitForFunction(() => !Array.from(document.querySelectorAll("dialog button")).find((button) => button.textContent.includes("Save as draft"))?.disabled);
  await save.click();
  await page.waitForURL(`${base}/home`);
  assert.equal(writes.at(-1).effects.rotate, 90);
  assert.deepEqual(errors, []);
});

test("saving a new editor creates one project and offers that draft on return", async (t) => {
  const { page, writes, errors } = await fixture(t);
  await page.goto(`${base}/editor`);
  await page.getByRole("button", { name: "Back to Home", exact: true }).click();
  await page.getByRole("dialog", { name: "Leave this project?" }).getByRole("button", { name: "Save as draft", exact: true }).click();
  await page.waitForURL(`${base}/home`);
  assert.equal(writes.filter((body) => !body.id).length, 1);
  const saved = JSON.parse(await page.evaluate((key) => localStorage.getItem(key), draftKey));
  assert.equal(saved.projectId, "proj_new_draft");
  await backToEditor(page);
  await page.getByRole("dialog", { name: "You have a new saved draft" }).getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.cut__project')?.textContent !== "Opening…");
  assert.equal(new URL(page.url()).searchParams.get("project"), "proj_new_draft");
  assert.deepEqual(errors, []);
});

test("saving editing progress keeps an already published project's post information", async (t) => {
  const published = { ...sampleProject(), status: "posted", postId: "yt_test", postUrl: "https://youtube.com/shorts/yt_test" };
  const { page, writes, errors } = await fixture(t, { project: published });
  await page.goto(`${base}/editor?project=proj_draft`);
  await page.getByRole("button", { name: "My existing project", exact: true }).waitFor();
  await page.getByRole("button", { name: "Back to Home", exact: true }).click();
  await page.getByRole("dialog", { name: "Leave this project?" }).getByRole("button", { name: "Save as draft", exact: true }).click();
  await page.waitForURL(`${base}/home`);
  assert.equal(writes.at(-1).status, "posted");
  assert.equal(writes.at(-1).postId, "yt_test");
  assert.equal(writes.at(-1).postUrl, published.postUrl);
  assert.deepEqual(errors, []);
});

test("Continue retries a temporary saved-project read failure", async (t) => {
  let reads = 0;
  const { page, errors } = await fixture(t, { initialDraft: draftPointer(), handle: async ({ pathname, respond }) => {
    if (pathname !== "/api/projects/proj_draft") return false;
    reads++;
    await respond(reads === 1 ? { detail: "The saved project is temporarily unavailable" } : sampleProject(), reads === 1 ? 503 : 200);
    return true;
  } });
  await page.goto(`${base}/editor`);
  await page.getByRole("dialog", { name: "You have a new saved draft" }).getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "My existing project", exact: true }).waitFor({ timeout: 15000 });
  assert.equal(new URL(page.url()).searchParams.get("project"), "proj_draft");
  assert.equal(reads, 2);
  assert.deepEqual(errors, []);
});
