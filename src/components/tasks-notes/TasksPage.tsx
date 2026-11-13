import { useRef, useState, type FormEvent } from "react";
import { Check, MessageSquare, Trash2, X } from "lucide-react";

import type { TaskItem, TaskStatus } from "../../../shared/tasks-notes";
import { TASK_TITLE_MAX } from "../../../shared/tasks-notes";
import { t } from "@/lib/i18n";
import { imeComposing } from "@/lib/send-key";
import { useTasksNotes } from "@/lib/tasks-notes";
import { useStore, type AppState } from "@/state/store";
import { Select } from "../Select";
import { TOOL_PAGE_TITLE, ToolPage, ToolPageHeader } from "../ToolPageShell";

const COLUMNS = [
  { status: "todo", title: "tasks.column.todo" },
  { status: "in_progress", title: "tasks.column.inProgress" },
  { status: "done", title: "tasks.column.done" },
] as const;
const STATUS_LABEL = { proposed: "tasks.column.proposed", todo: "tasks.column.todo", in_progress: "tasks.column.inProgress", done: "tasks.column.done" } as const;

/** Where a task's source chat opens: the conversation when its bot still has it, else the bot. */
export function chatForTask(task: TaskItem, state: Pick<AppState, "bots">): { type: "switchTask"; botId: string; threadId: string } | { type: "select"; id: string } | null {
  const bot = state.bots.find((candidate) => candidate.id === task.botId);
  if (!bot) return null;
  const holds = task.threadId && (bot.threadId === task.threadId || (bot.tasks ?? []).some((one) => one.threadId === task.threadId));
  return holds ? { type: "switchTask", botId: bot.id, threadId: task.threadId! } : { type: "select", id: bot.id };
}

export function TasksPage() {
  const { state, dispatch } = useStore();
  const board = useTasksNotes();
  const [title, setTitle] = useState("");
  const back = useRef<HTMLButtonElement>(null);
  const { tasks } = board;
  const botName = (id?: string) => state.bots.find((bot) => bot.id === id)?.name;

  const add = (event: FormEvent) => {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    setTitle("");
    void board.addTask(text);
  };

  const card = (task: TaskItem) => {
    const chat = chatForTask(task, state);
    return (
      <li key={task.id} data-task={task.id} className="rounded-xl border border-hairline/40 bg-card p-3">
        <p className="break-words text-[14px] font-medium leading-5 text-ink">{task.title}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Select size="sm" aria-label={t("tasks.assignee", { title: task.title })} value={task.botId ?? ""} onChange={(event) => void board.patchTask(task.id, { botId: event.target.value || null })}>
            <option value="">{t("tasks.unassigned")}</option>
            {state.bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </Select>
          <Select size="sm" aria-label={t("tasks.status", { title: task.title })} value={task.status} onChange={(event) => void board.patchTask(task.id, { status: event.target.value as TaskStatus })}>
            {COLUMNS.map((column) => <option key={column.status} value={column.status}>{t(column.title)}</option>)}
          </Select>
          <span className="ml-auto flex items-center gap-1">
            {chat && <button type="button" className="ui-icon-button size-8 text-ink-secondary hover:text-ink" aria-label={t("tasks.openChat", { title: task.title })} title={t("tasks.openChat", { title: task.title })} onClick={() => dispatch(chat)}><MessageSquare size={15} /></button>}
            <button type="button" className="ui-icon-button size-8 text-ink-secondary hover:text-danger" aria-label={t("tasks.delete", { title: task.title })} title={t("tasks.delete", { title: task.title })} onClick={() => void board.removeTask(task.id)}><Trash2 size={15} /></button>
          </span>
        </div>
      </li>
    );
  };

  const proposed = tasks?.filter((task) => task.status === "proposed") ?? [];
  return (
    <ToolPage label={t("tasks.title")}>
      <ToolPageHeader backLabel={t("automations.back")} onBack={() => dispatch({ type: "showChat" })} backRef={back}>
        <h1 className={TOOL_PAGE_TITLE}>{t("tasks.title")}</h1>
        <form onSubmit={add} className="ml-auto flex min-w-0 flex-1 items-center gap-2 sm:max-w-md">
          <input
            value={title}
            maxLength={TASK_TITLE_MAX}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => { if (imeComposing(event.nativeEvent)) event.stopPropagation(); }}
            aria-label={t("tasks.add.label")}
            placeholder={t("tasks.add.placeholder")}
            className="min-w-0 flex-1 rounded-lg bg-raised/70 px-3 py-2 text-[14px] text-ink placeholder:text-ink-secondary focus:outline-none"
          />
          <button type="submit" className="ui-button ui-button-primary" disabled={!title.trim()}>{t("tasks.add.button")}</button>
        </form>
      </ToolPageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto" data-tasks={tasks ? tasks.length : "loading"}>
        <div className="mx-auto w-full max-w-5xl space-y-4 p-4 sm:p-6">
          {board.failed && !tasks ? (
            <section role="alert" className="px-6 py-16 text-center">
              <p className="text-[14px] text-ink-secondary">{t("tasks.loadFailed")}</p>
              <button type="button" className="ui-button mt-4" onClick={() => void board.reload()}>{t("common.tryAgain")}</button>
            </section>
          ) : tasks && (
            <>
              {proposed.length > 0 && (
                <section aria-label={t("tasks.column.proposed")} data-proposals className="rounded-xl border border-accent/40 bg-accent/5 p-3">
                  <h2 className="mb-2 text-[13px] font-semibold text-ink">{t("tasks.proposed.title")}</h2>
                  <ul className="space-y-2">
                    {proposed.map((task) => (
                      <li key={task.id} data-task={task.id} className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 break-words text-[14px] text-ink">{task.title}
                          {botName(task.botId) && <span className="ml-2 text-[12px] text-ink-secondary">{t("tasks.proposed.by", { name: botName(task.botId)! })}</span>}
                        </span>
                        <button type="button" className="ui-button ui-button-primary" onClick={() => void board.patchTask(task.id, { status: "todo" })}><Check size={14} />{t("tasks.approve")}</button>
                        <button type="button" className="ui-button" onClick={() => void board.removeTask(task.id)}><X size={14} />{t("tasks.dismiss")}</button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <div className="grid gap-4 md:grid-cols-3">
                {COLUMNS.map((column) => {
                  const rows = tasks.filter((task) => task.status === column.status);
                  return (
                    <section key={column.status} aria-label={t(STATUS_LABEL[column.status])} data-column={column.status} className="min-w-0 rounded-xl bg-raised/40 p-3">
                      <h2 className="mb-2 flex items-center justify-between text-[13px] font-semibold text-ink">{t(column.title)}<span className="text-[12px] font-normal text-ink-secondary">{rows.length}</span></h2>
                      {rows.length ? <ul className="space-y-2">{rows.map(card)}</ul> : <p className="px-1 py-4 text-[13px] text-ink-secondary">{t("tasks.column.empty")}</p>}
                    </section>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </ToolPage>
  );
}
