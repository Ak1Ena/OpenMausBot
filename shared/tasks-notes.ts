export const TASK_STATUSES = ["proposed", "todo", "in_progress", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_TITLE_MAX = 160;
export const NOTE_TITLE_MAX = 120;
export const NOTE_BODY_MAX = 20_000;

/** One card on the Tasks board (GET /api/tasks-notes). `proposed` is a bot's suggestion the person has not approved yet. */
export interface TaskItem {
  id: string;
  title: string;
  status: TaskStatus;
  /** The bot the task is assigned to. */
  botId?: string;
  /** The conversation the task came from. */
  threadId?: string;
  createdAt: number;
  updatedAt: number;
}

/** A note the person wrote. Bots read it; only the person edits it. */
export interface NoteItem {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
}

export interface TasksNotesList {
  tasks: TaskItem[];
  notes: NoteItem[];
}
