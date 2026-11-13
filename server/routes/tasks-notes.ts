import type { TasksNotes } from "../tasks-notes.ts";
import { TasksNotesError } from "../tasks-notes.ts";
import { PASS, type RouteHandler } from "./table.ts";

const objectBody = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** GET /api/tasks-notes lists the board and the notes. The board takes a person's task (POST /api/tasks) and its changes
 * (PATCH, DELETE /api/tasks/:id); notes are written the same way under /api/notes. All of it needs an admin session: a bot's
 * only way in is `propose_task` (/api/internal/tasks), which can add a task as `proposed` and never touches a note. */
export function createTasksNotesRoutes(deps: { data: TasksNotes }): RouteHandler {
  const { data } = deps;
  return async ({ req, res, path, method, json, readBody }) => {
    const item = /^\/api\/(tasks|notes)(?:\/([\w-]{1,64}))?$/.exec(path);
    if (path === "/api/tasks-notes" && method === "GET") return json(res, 200, data.list());
    if (!item) return PASS;
    const [, kind, id] = item;
    try {
      if (!id && method === "POST") {
        const body = objectBody(await readBody(req, 64 * 1024));
        if (kind === "tasks") {
          const botId = typeof body.botId === "string" ? body.botId : undefined, threadId = typeof body.threadId === "string" ? body.threadId : undefined;
          return json(res, 201, data.addTask({ title: body.title, botId, threadId }));
        }
        return json(res, 201, data.addNote({ title: body.title, body: body.body }));
      }
      if (id && method === "PATCH") {
        const body = objectBody(await readBody(req, 64 * 1024));
        return json(res, 200, kind === "tasks" ? data.patchTask(id, body) : data.patchNote(id, body));
      }
      if (id && method === "DELETE") {
        if (kind === "tasks") data.removeTask(id); else data.removeNote(id);
        return json(res, 200, { ok: true });
      }
    } catch (error) {
      if (error instanceof TasksNotesError) return json(res, error.status, { error: error.message });
      throw error;
    }
    return PASS;
  };
}
