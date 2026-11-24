import { afterEach, describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../system-prompt.ts";
import { phoneSystemPrompt, phoneWithheldPrompt } from "../phones/access.ts";
import { PHONE_PLACE_PROMPT } from "../phones/instructions.ts";
import { deletePromptSplitReceipt, readPromptSplitReceipt, splitSessionPrompt, writePromptSplitReceipt } from "./prompt-split.ts";

// The phone section of a turn depends on who sent it: the owner at the computer gets the phone's tools,
// a webhook or a teammate's report gets "the phone is not available here". Same bot, same conversation.
const bot = { id: "bot-1", name: "Kiwi", phoneApps: { calendar: "write", messages: "write" } } as const;
const phone = { name: "iPhone", platform: "ios" as const, capabilities: { calendar: "1", messages: "1" } };
const mountedText = phoneSystemPrompt(bot, [phone]);
const withheldText = phoneWithheldPrompt(bot, [phone]);

function turnPrompt(person: boolean) {
  return buildSystemPrompt("You are Kiwi, a personal bot in OpenMausBot.", "Be brief.", [
    { id: "coordination", label: "Team", text: " Work with your team." },
    { id: "device", label: "Phone", text: person ? mountedText : withheldText },
    { id: "device-place", label: "Where the person is", text: person ? PHONE_PLACE_PROMPT.computer : "" },
    { id: "memory", label: "Memory", text: " Your memory: likes tea." },
  ]);
}

const SCOPE = "device-prompt-split-test";
const KEY = "thread-1";
afterEach(() => deletePromptSplitReceipt(SCOPE, KEY));

/** Runs turns through the real split, as the ACP driver does: read receipt, split, write receipt. */
function fullTurns(senders: boolean[]): string {
  deletePromptSplitReceipt(SCOPE, KEY);
  return senders.map((person) => {
    const built = turnPrompt(person);
    const previous = readPromptSplitReceipt(SCOPE, KEY);
    const composed = splitSessionPrompt(built.stable, built.volatile, previous, built.text, "hello", false, 8);
    writePromptSplitReceipt(SCOPE, KEY, composed.receipt);
    return composed.text.startsWith("You are Kiwi") ? "F" : ".";
  }).join("");
}

describe("the phone section and the stable prompt half", () => {
  it("the two phone texts really differ", () => {
    expect(mountedText).toContain("this bot may use:");
    expect(withheldText).toContain("are not available in this conversation");
  });

  it("keeps the stable half the same whoever sent the turn", () => {
    expect(turnPrompt(true).stable).toBe(turnPrompt(false).stable);
  });

  it("does not resend the whole prompt when a person and a webhook take turns", () => {
    // person, webhook, person, webhook ... for 12 turns: only turn 1 and the 8-turn re-anchor (turn 10) are full.
    const senders = Array.from({ length: 12 }, (_, i) => i % 2 === 0);
    expect(fullTurns(senders)).toBe("F........F..");
  });
});
