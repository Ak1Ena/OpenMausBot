import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { afterEach, expect, it } from "vitest";

import { json, readBody } from "./harness/http.ts";
import { createTasksNotesRoutes } from "./routes/tasks-notes.ts";
import { PROPOSED_MAX, TasksNotes, TasksNotesError } from "./tasks-notes.ts";

const dirs: string[] = [];
const fresh = () => { const dir = mkdtempSync(join(tmpdir(), "tasks-notes-")); dirs.push(dir); return join(dir, "tasks-notes.json"); };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("keeps tasks and notes across a restart", () => {
  const file = fresh();
  const first = new TasksNotes(file);
  const task = first.addTask({ title: "  Ship   it ", botId: "b1", threadId: "t1" });
  first.patchTask(task.id, { status: "in_progress" });
  first.addNote({ title: "Rules", body: "Be kind" });
  const again = new TasksNotes(file).list();
  expect(again.tasks).toMatchObject([{ title: "Ship it", status: "in_progress", botId: "b1", threadId: "t1" }]);
  expect(again.notes).toMatchObject([{ title: "Rules", body: "Be kind" }]);
});

it("starts empty when the file is missing or damaged, and rejects bad input", () => {
  const file = fresh();
  writeFileSync(file, "{not json");
  const store = new TasksNotes(file);
  expect(store.list()).toEqual({ tasks: [], notes: [] });
  expect(() => store.addTask({ title: "   " })).toThrow(TasksNotesError);
  const task = store.addTask({ title: "x" });
  expect(() => store.patchTask(task.id, { status: "bogus" })).toThrow("Unknown status.");
  expect(() => store.patchTask("nope", {})).toThrow("No such task.");
  expect(() => store.removeNote("nope")).toThrow("No such note.");
});

it("masks a secret in a task a bot proposes", () => {
  const task = new TasksNotes(fresh()).addTask({ title: "use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", status: "proposed" });
  expect(task.status).toBe("proposed");
  expect(task.title).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
});

it("masks a secret in a title that is edited later, too", () => {
  const store = new TasksNotes(fresh());
  const task = store.addTask({ title: "plain", status: "todo" });
  expect(store.patchTask(task.id, { title: "use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" }).title).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
});

it("shows bots the notes as read-only data, newest first, within a budget", () => {
  const store = new TasksNotes(fresh());
  expect(store.systemPrompt()).toBe("");
  store.addNote({ title: "Old", body: "first" });
  store.addNote({ title: "New", body: "second" });
  const prompt = store.systemPrompt();
  expect(prompt).toContain("read-only for you");
  expect(prompt.indexOf("New")).toBeLessThan(prompt.indexOf("Old"));
  store.addNote({ title: "Huge", body: "x".repeat(9_000) });
  expect(store.systemPrompt()).not.toContain("xxxxxxxxxx");
});

it("serves the board over HTTP and answers 404 for an unknown task", async () => {
  const data = new TasksNotes(fresh());
  const handler = createTasksNotesRoutes({ data });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    void handler({ req, res, url, path: url.pathname, method: req.method!, auth: {} as never, json, readBody }).then((out) => { if (typeof out === "symbol") { res.statusCode = 418; res.end(); } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (method: string, path: string, body?: object) => {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };
  try {
    const task = await call("POST", "/api/tasks", { title: "Write docs" });
    expect(task.status).toBe(201);
    expect((await call("PATCH", `/api/tasks/${task.body.id}`, { status: "done" })).body.status).toBe("done");
    const note = await call("POST", "/api/notes", { title: "Hi", body: "there" });
    expect((await call("PATCH", `/api/notes/${note.body.id}`, { body: "changed" })).body.body).toBe("changed");
    expect((await call("GET", "/api/tasks-notes")).body).toMatchObject({ tasks: [{ title: "Write docs" }], notes: [{ body: "changed" }] });
    expect((await call("DELETE", "/api/tasks/missing")).status).toBe(404);
    expect((await call("POST", "/api/tasks", null as never)).status).toBe(400);
  } finally {
    server.close();
  }
});

it("caps and dedupes bot suggestions so they cannot fill the board", () => {
  const store = new TasksNotes(fresh());
  const first = store.addTask({ title: "Same", status: "proposed" });
  expect(store.addTask({ title: "Same", status: "proposed" }).id).toBe(first.id);
  for (let i = 1; i < PROPOSED_MAX; i++) store.addTask({ title: `Idea ${i}`, status: "proposed" });
  expect(() => store.addTask({ title: "One more", status: "proposed" })).toThrow(TasksNotesError);
  expect(store.addTask({ title: "Mine" }).status).toBe("todo");
});

it("keeps smaller notes in the prompt when one note is too big, and keeps a damaged file aside", () => {
  const file = fresh();
  const store = new TasksNotes(file);
  store.addNote({ title: "Small", body: "keep me" });
  store.addNote({ title: "Huge", body: "y".repeat(9_000) });
  expect(store.systemPrompt()).toContain("keep me");
  writeFileSync(file, "{bad");
  new TasksNotes(file);
  expect(readFileSync(`${file}.unreadable`, "utf8")).toBe("{bad");
});
