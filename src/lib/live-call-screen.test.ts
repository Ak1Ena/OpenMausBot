import { describe, expect, it } from "vitest";
import { applyScreenFrame, NEW_SCREEN } from "./live-call-media";

describe("full-screen call captions", () => {
  it("joins pieces of one turn in order", () => {
    let s = applyScreenFrame(NEW_SCREEN, { kind: "transcript", role: "user", text: "what is " });
    s = applyScreenFrame(s, { kind: "transcript", role: "user", text: "the time" });
    s = applyScreenFrame(s, { kind: "transcript", role: "model", text: "It is " });
    s = applyScreenFrame(s, { kind: "transcript", role: "model", text: "noon." });
    expect(s.userLine).toBe("what is the time");
    expect(s.botLine).toBe("It is noon.");
  });

  it("clears both lines when the person speaks after the voice's turn", () => {
    let s = applyScreenFrame(NEW_SCREEN, { kind: "transcript", role: "model", text: "Hello" });
    s = applyScreenFrame(s, { kind: "turn_complete" });
    s = applyScreenFrame(s, { kind: "transcript", role: "user", text: "Hi again" });
    expect(s).toMatchObject({ userLine: "Hi again", botLine: "", turnDone: false });
  });

  it("shows the working chip from tool start to done or cancelled", () => {
    const started = applyScreenFrame(NEW_SCREEN, { kind: "tool", state: "start", label: "check the deploy" });
    expect(started.tool).toBe("check the deploy");
    expect(applyScreenFrame(started, { kind: "tool", state: "done", label: "check the deploy" }).tool).toBeNull();
    expect(applyScreenFrame(started, { kind: "tool", state: "cancelled", label: "check the deploy" }).tool).toBeNull();
  });
});
