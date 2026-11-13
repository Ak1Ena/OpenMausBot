import { useEffect, useRef, useState } from "react";
import { FilePlus2, Trash2 } from "lucide-react";

import type { NoteItem } from "../../../shared/tasks-notes";
import { NOTE_BODY_MAX, NOTE_TITLE_MAX } from "../../../shared/tasks-notes";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useTasksNotes } from "@/lib/tasks-notes";
import { useStore } from "@/state/store";
import { TOOL_PAGE_TITLE, ToolPage, ToolPageActions, ToolPageHeader } from "../ToolPageShell";

function NoteEditor({ note, onSave, onDelete }: { note: NoteItem; onSave: (patch: { title: string; body: string }) => void; onDelete: () => void }) {
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const dirty = title.trim() !== note.title || body !== note.body;
  const save = () => { if (dirty && title.trim()) onSave({ title: title.trim(), body }); };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <input
        value={title}
        maxLength={NOTE_TITLE_MAX}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={save}
        aria-label={t("notes.titleLabel")}
        className="w-full rounded-lg bg-raised/70 px-3 py-2 text-[16px] font-semibold text-ink focus:outline-none"
      />
      <textarea
        value={body}
        maxLength={NOTE_BODY_MAX}
        onChange={(event) => setBody(event.target.value)}
        onBlur={save}
        aria-label={t("notes.bodyLabel")}
        placeholder={t("notes.bodyPlaceholder")}
        className="min-h-[220px] w-full flex-1 resize-none rounded-lg bg-raised/70 px-3 py-2 text-[14px] leading-6 text-ink placeholder:text-ink-secondary focus:outline-none"
      />
      <div className="flex items-center gap-2">
        <button type="button" className="ui-button ui-button-primary" disabled={!dirty || !title.trim()} onClick={save}>{t("notes.save")}</button>
        <button type="button" className="ui-button ml-auto" onClick={onDelete}><Trash2 size={14} />{t("notes.delete")}</button>
      </div>
      <p className="text-[12px] text-ink-secondary">{t("notes.botsReadOnly")}</p>
    </div>
  );
}

export function NotesPage() {
  const { dispatch } = useStore();
  const board = useTasksNotes();
  const [picked, setPicked] = useState<string | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const { notes } = board;
  const note = notes?.find((one) => one.id === picked) ?? notes?.[0] ?? null;
  useEffect(() => { if (picked && notes && !notes.some((one) => one.id === picked)) setPicked(null); }, [notes, picked]);

  const create = async () => {
    const made = await board.addNote(t("notes.newTitle"));
    setPicked(made.id);
  };

  return (
    <ToolPage label={t("notes.title")}>
      <ToolPageHeader backLabel={t("automations.back")} onBack={() => dispatch({ type: "showChat" })} backRef={back}>
        <h1 className={TOOL_PAGE_TITLE}>{t("notes.title")}</h1>
        <ToolPageActions>
          <button type="button" className="ui-button ui-button-primary" onClick={() => void create()}><FilePlus2 size={14} />{t("notes.new")}</button>
        </ToolPageActions>
      </ToolPageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto" data-notes={notes ? notes.length : "loading"}>
        <div className="mx-auto w-full max-w-5xl p-4 sm:p-6">
          {board.failed && !notes ? (
            <section role="alert" className="px-6 py-16 text-center">
              <p className="text-[14px] text-ink-secondary">{t("notes.loadFailed")}</p>
              <button type="button" className="ui-button mt-4" onClick={() => void board.reload()}>{t("common.tryAgain")}</button>
            </section>
          ) : notes && notes.length === 0 ? (
            <section aria-label={t("notes.empty.title")} className="px-6 py-16 text-center">
              <h2 className="text-[15px] font-semibold text-ink">{t("notes.empty.title")}</h2>
              <p className="mx-auto mt-1 max-w-sm text-[14px] text-ink-secondary">{t("notes.empty.body")}</p>
            </section>
          ) : notes && note && (
            <div className="flex flex-col gap-4 md:flex-row">
              <ul aria-label={t("notes.title")} className="flex shrink-0 gap-1 overflow-x-auto md:w-60 md:flex-col md:overflow-visible">
                {notes.map((one) => (
                  <li key={one.id} className="shrink-0 md:shrink">
                    <button type="button" data-note={one.id} aria-current={one.id === note.id ? "true" : undefined} onClick={() => setPicked(one.id)}
                      className={cn("w-full truncate rounded-lg px-3 py-2 text-left text-[14px]", one.id === note.id ? "bg-raised text-ink" : "text-ink-secondary hover:bg-raised/50")}>{one.title}</button>
                  </li>
                ))}
              </ul>
              <NoteEditor key={`${note.id}:${note.updatedAt}`} note={note} onSave={(patch) => void board.patchNote(note.id, patch)} onDelete={() => void board.removeNote(note.id)} />
            </div>
          )}
        </div>
      </div>
    </ToolPage>
  );
}
