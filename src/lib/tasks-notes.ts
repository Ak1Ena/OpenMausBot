import { useCallback, useEffect, useState } from "react";

import type { NoteItem, TaskItem, TasksNotesList } from "../../shared/tasks-notes";
import { api } from "@/state/api";

const REFRESH_MS = 8_000;

/** The board and the notes, refreshed while a page that shows them is open so a bot's proposal appears on its own. */
export function useTasksNotes() {
  const [data, setData] = useState<TasksNotesList | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api<TasksNotesList>("/api/tasks-notes", { background: true }));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const send = useCallback(async (method: "POST" | "PATCH" | "DELETE", path: string, body?: object) => {
    const answer = await api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    await load();
    return answer;
  }, [load]);

  return {
    tasks: data?.tasks ?? null, notes: data?.notes ?? null, failed, reload: load,
    addTask: (title: string) => send("POST", "/api/tasks", { title }) as Promise<TaskItem>,
    patchTask: (id: string, patch: Partial<Pick<TaskItem, "title" | "status">> & { botId?: string | null }) => send("PATCH", `/api/tasks/${id}`, patch),
    removeTask: (id: string) => send("DELETE", `/api/tasks/${id}`),
    addNote: (title: string) => send("POST", "/api/notes", { title, body: "" }) as Promise<NoteItem>,
    patchNote: (id: string, patch: Partial<Pick<NoteItem, "title" | "body">>) => send("PATCH", `/api/notes/${id}`, patch),
    removeNote: (id: string) => send("DELETE", `/api/notes/${id}`),
  };
}
