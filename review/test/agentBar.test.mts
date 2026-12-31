import { test } from "node:test";
import assert from "node:assert/strict";
import {
  anyNotPickedUp,
  connectionLine,
  NOT_PICKED_UP_MS,
  parseAtLine,
  submitButtonState,
  undoButtonState,
  undoLabel,
  type AtLineEntry,
} from "../src/page/agentBar.ts";

const catalogEntries: AtLineEntry[] = [
  { group: "Effects", id: "dissolve", name: "Dissolve" },
  { group: "Effects", id: "scan", name: "Scan wave" },
  { group: "Effects", id: "snow", name: "Snow" },
  { group: "Graphics", id: "sign", name: "Hanging sign" },
  { group: "Graphics", id: "label", name: "Label" },
  { group: "Movement", id: "walk", name: "Walk" },
  { group: "Backgrounds", id: "sky", name: "Sky gradient" },
];

test("parseAtLine: @dissolve from here names dissolve; @ make it glow names none", { timeout: 10_000 }, () => {
  assert.deepEqual(parseAtLine("@dissolve from here", catalogEntries), {
    item: { group: "Effects", id: "dissolve", name: "Dissolve" },
    text: "from here",
  });

  assert.deepEqual(parseAtLine("@ make it glow", catalogEntries), {
    item: null,
    text: "make it glow",
  });
});

test("parseAtLine matches ids and names case-insensitively and ignores non-droppable groups", { timeout: 10_000 }, () => {
  assert.deepEqual(parseAtLine("@DISSOLVE, slower", catalogEntries), {
    item: { group: "Effects", id: "dissolve", name: "Dissolve" },
    text: "slower",
  });

  assert.deepEqual(parseAtLine("@Label above the door", catalogEntries), {
    item: { group: "Graphics", id: "label", name: "Label" },
    text: "above the door",
  });

  assert.deepEqual(parseAtLine("@Hanging sign near exit", catalogEntries), {
    item: { group: "Graphics", id: "sign", name: "Hanging sign" },
    text: "near exit",
  });

  assert.deepEqual(parseAtLine("@dissolve", catalogEntries), {
    item: { group: "Effects", id: "dissolve", name: "Dissolve" },
    text: "",
  });

  // Non-droppable groups (Movement, Backgrounds) cannot be draft items
  assert.deepEqual(parseAtLine("@walk faster", catalogEntries), {
    item: null,
    text: "walk faster",
  });

  // Plain line without @ still creates a free-text draft
  assert.deepEqual(parseAtLine("soften the lighting", catalogEntries), {
    item: null,
    text: "soften the lighting",
  });

  // Blank or bare @ produces null
  assert.equal(parseAtLine("", catalogEntries), null);
  assert.equal(parseAtLine("   ", catalogEntries), null);
  assert.equal(parseAtLine("@", catalogEntries), null);
  assert.equal(parseAtLine("@   ", catalogEntries), null);
});

test("submitButtonState reads Submit 2 with two drafts and is disabled with none", { timeout: 10_000 }, () => {
  assert.deepEqual(submitButtonState([]), {
    count: 0,
    label: "Submit",
    disabled: true,
  });

  assert.deepEqual(
    submitButtonState([
      { status: "open", stage: "submitted" },
      { status: "open", stage: "taken" },
      { status: "done", stage: "draft" },
    ]),
    {
      count: 0,
      label: "Submit",
      disabled: true,
    },
  );

  assert.deepEqual(
    submitButtonState([
      { status: "open", stage: "draft" },
      { status: "open", stage: "draft" },
      { status: "open", stage: "submitted" },
    ]),
    {
      count: 2,
      label: "Submit 2",
      disabled: false,
    },
  );
});

test("undoButtonState shows the newest step label and disables when empty or busy", { timeout: 10_000 }, () => {
  assert.deepEqual(undoButtonState(null), {
    stepId: null,
    label: "Undo",
    disabled: true,
  });

  assert.deepEqual(
    undoButtonState({ id: 7, who: "window", label: "dissolve speed 4 -> 6" }),
    {
      stepId: 7,
      label: "Undo you: dissolve speed 4 -> 6",
      disabled: false,
    },
  );

  assert.deepEqual(
    undoButtonState({ id: 7, who: "window", label: "dissolve speed 4 -> 6" }, true),
    {
      stepId: 7,
      label: "Undo you: dissolve speed 4 -> 6",
      disabled: true,
    },
  );
});

test("connectionLine says what the window can know, with the exact texts", { timeout: 10_000 }, () => {
  assert.equal(
    connectionLine({ connected: true, push: true }, 3, false),
    "● Agent connected · live push on — Submit sends straight to it",
  );
  assert.equal(
    connectionLine({ connected: true, push: false }, 3, false),
    '○ Agent connected — 3 drafts ready; Submit, then say "do my notes"',
  );
  assert.equal(connectionLine({ connected: false, push: false }, 3, false), "○ No agent connected — 3 drafts ready");
  assert.equal(connectionLine({ connected: false, push: true }, 0, false), "○ No agent connected — 0 drafts ready");
  assert.match(connectionLine({ connected: true, push: true }, 0, true), / · not picked up: say "do my notes"$/);
});

test("a single draft is singular with or without an agent", () => {
  for (const connected of [false, true]) {
    for (const timeline of [false, true]) {
      assert.match(connectionLine({ connected, push: false }, 1, false, timeline), /1 draft ready/);
    }
  }
});

test("the timeline explains local notes only when disconnected and keeps pending requests visible", () => {
  const disconnected = { connected: false, push: false };
  const hint = "○ Notes stay local · Use “Copy notes for assistant” · No agent connected";
  assert.equal(connectionLine(disconnected, 0, false, true), hint);
  assert.equal(connectionLine(disconnected, 2, false, true), hint + " · 2 drafts ready");
  assert.match(connectionLine(disconnected, 0, true, true), /not picked up/);
  for (const push of [false, true]) {
    const connected = { connected: true, push };
    assert.equal(connectionLine(connected, 1, false, true), connectionLine(connected, 1, false));
  }
});

test("a submitted request waiting over 60 s adds 'not picked up'; taken or withdrawn ones are forgotten", { timeout: 10_000 }, () => {
  const seen = new Map<string, number>();
  const sub = { id: "d1", status: "open", stage: "submitted" } as const;
  assert.equal(anyNotPickedUp([sub], seen, 1_000), false, "first seen now");
  assert.equal(anyNotPickedUp([sub], seen, 1_000 + NOT_PICKED_UP_MS), false, "exactly 60 s is not over");
  assert.equal(anyNotPickedUp([sub], seen, 1_001 + NOT_PICKED_UP_MS), true);
  assert.equal(anyNotPickedUp([{ ...sub, stage: "taken" }], seen, 200_000), false, "taken: picked up");
  assert.equal(seen.size, 0);
  assert.equal(anyNotPickedUp([sub], seen, 300_000), false, "submitted again: the clock starts over");
  assert.equal(anyNotPickedUp([{ id: "d2", status: "open", stage: "draft" }], seen, 400_000), false, "a draft is not waiting");
});

test("undoLabel says who made the step without doubling a prefix", { timeout: 10_000 }, () => {
  assert.equal(undoLabel({ who: "window", label: "dissolve speed 4 -> 6" }), "Undo you: dissolve speed 4 -> 6");
  assert.equal(undoLabel({ who: "agent", label: "request #12, sign fitted" }), "Undo agent: request #12, sign fitted");
  assert.equal(undoLabel({ who: "agent", label: "agent: request #12, sign fitted" }), "Undo agent: request #12, sign fitted");
  assert.equal(undoLabel({ who: "outside", label: "file changed outside the window" }), "Undo: file changed outside the window");
  assert.equal(undoButtonState({ id: 7, who: "window", label: "x" }).label, "Undo you: x");
});
