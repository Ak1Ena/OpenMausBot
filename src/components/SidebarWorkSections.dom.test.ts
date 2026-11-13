// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { initialState } from "@/state/store";

const board = vi.hoisted(() => ({
  tasks: [
    { id: "t1", title: "Review the invoice", status: "proposed", botId: "b1", createdAt: 1, updatedAt: 1 },
    { id: "t2", title: "Ship the release", status: "in_progress", createdAt: 1, updatedAt: 1 },
    { id: "t3", title: "Old thing", status: "done", createdAt: 1, updatedAt: 1 },
  ],
  notes: [{ id: "n1", title: "House rules", body: "Be kind", updatedAt: 1 }],
}));
const dispatch = vi.hoisted(() => vi.fn());

vi.mock("@/state/store", async (original) => ({ ...await original<typeof import("@/state/store")>(), useStore: () => ({ state: initialState, dispatch }) }));
vi.mock("@/lib/tasks-notes", () => ({ useTasksNotes: () => ({ tasks: board.tasks, notes: board.notes, failed: false }) }));

import { SidebarWorkSections } from "./SidebarWorkSections";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("lists open tasks and notes as two sections that open their pages", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(createElement(SidebarWorkSections)); });
  const tasks = document.querySelector('[data-sidebar-section="tasks"]')!, notes = document.querySelector('[data-sidebar-section="notes"]')!;
  expect(tasks.textContent).toContain("Review the invoice");
  expect(tasks.textContent).toContain("Ship the release");
  expect(tasks.textContent, "a finished task is not listed").not.toContain("Old thing");
  expect(tasks.querySelector('[data-sidebar-nav="tasks"]')!.textContent, "one bot suggestion waits for approval").toContain("1");
  expect(notes.textContent).toContain("House rules");
  act(() => notes.querySelector<HTMLButtonElement>('[data-sidebar-nav="notes"]')!.click());
  expect(dispatch).toHaveBeenCalledWith({ type: "showNotes" });
  act(() => tasks.querySelector<HTMLButtonElement>('[data-sidebar-nav="tasks"]')!.click());
  expect(dispatch).toHaveBeenCalledWith({ type: "showTasks" });
  act(() => root.unmount());
});
