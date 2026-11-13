import { ListChecks, StickyNote } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useTasksNotes } from "@/lib/tasks-notes";
import { useStore } from "@/state/store";
import { SidebarSectionHeader } from "./SidebarSectionHeader";

const SHOWN = 4;

function Row({ id, icon, label, muted = false, active = false, badge, onClick }: { id: string; icon: ReactNode; label: string; muted?: boolean; active?: boolean; badge?: number; onClick: () => void }) {
  return (
    <button type="button" data-sidebar-nav={id} onClick={onClick} aria-current={active ? "page" : undefined}
      className={cn("flex min-h-8 w-full items-center gap-3 rounded-xl px-3 py-1 text-left transition-colors", active ? "bg-raised text-ink" : "hover:bg-raised/50", muted ? "text-ink-secondary" : "text-ink")}>
      {icon}
      <span className="flex-1 truncate text-[14px] leading-5">{label}</span>
      {badge ? <span className="rounded-full bg-accent px-1.5 text-[11px] font-medium leading-4 text-white">{badge}</span> : null}
    </button>
  );
}

/** Two sections under the bot list: the open tasks (what bots proposed first) and the person's shared notes. */
export function SidebarWorkSections() {
  const { state, dispatch } = useStore();
  const { tasks, notes } = useTasksNotes();
  const [closed, setClosed] = useState({ tasks: false, notes: false });
  const toggle = (key: "tasks" | "notes") => setClosed((current) => ({ ...current, [key]: !current[key] }));
  const open = (tasks ?? []).filter((task) => task.status !== "done").sort((a, b) => Number(b.status === "proposed") - Number(a.status === "proposed"));
  const proposed = open.filter((task) => task.status === "proposed").length;
  const showTasks = () => dispatch({ type: "showTasks" });
  const showNotes = () => dispatch({ type: "showNotes" });
  return (
    <div data-sidebar-work="">
      <section aria-label={t("sidebar.section.tasks")} data-sidebar-section="tasks">
        <SidebarSectionHeader name={t("sidebar.section.tasks")} collapsed={closed.tasks} alert={closed.tasks && proposed > 0} onToggle={() => toggle("tasks")} reorderable={false} dragging={false} />
        {!closed.tasks && (
          <div className="flex flex-col gap-0.5">
            {open.slice(0, SHOWN).map((task) => (
              <Row key={task.id} id={`task-${task.id}`} icon={<ListChecks size={16} className="shrink-0 text-ink-secondary" />} label={task.title} onClick={showTasks} />
            ))}
            <Row id="tasks" icon={<ListChecks size={18} className={state.activeView === "tasks" ? "text-accent" : "text-ink-secondary"} />} muted={open.length > 0}
              label={open.length > SHOWN ? t("sidebar.tasks.all", { count: open.length }) : open.length ? t("sidebar.tasks.board") : t("sidebar.tasks.empty")}
              active={state.activeView === "tasks"} badge={proposed} onClick={showTasks} />
          </div>
        )}
      </section>
      <section aria-label={t("sidebar.section.notes")} data-sidebar-section="notes">
        <SidebarSectionHeader name={t("sidebar.section.notes")} collapsed={closed.notes} onToggle={() => toggle("notes")} reorderable={false} dragging={false} />
        {!closed.notes && (
          <div className="flex flex-col gap-0.5">
            {(notes ?? []).slice(0, SHOWN).map((note) => (
              <Row key={note.id} id={`note-${note.id}`} icon={<StickyNote size={16} className="shrink-0 text-ink-secondary" />} label={note.title} onClick={showNotes} />
            ))}
            <Row id="notes" icon={<StickyNote size={18} className={state.activeView === "notes" ? "text-accent" : "text-ink-secondary"} />} muted={(notes?.length ?? 0) > 0}
              label={(notes?.length ?? 0) > SHOWN ? t("sidebar.notes.all", { count: notes!.length }) : notes?.length ? t("sidebar.notes.open") : t("sidebar.notes.empty")}
              active={state.activeView === "notes"} onClick={showNotes} />
          </div>
        )}
      </section>
    </div>
  );
}
