import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseAtLine,
  submitButtonState,
  undoButtonState,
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

test("parseAtLine: @dissolve from here names dissolve; @ make it glow names none", { timeout: 5000 }, () => {
  assert.deepEqual(parseAtLine("@dissolve from here", catalogEntries), {
    item: { group: "Effects", id: "dissolve", name: "Dissolve" },
    text: "from here",
  });

  assert.deepEqual(parseAtLine("@ make it glow", catalogEntries), {
    item: null,
    text: "make it glow",
  });
});

test("parseAtLine matches ids and names case-insensitively and ignores non-droppable groups", { timeout: 5000 }, () => {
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

test("submitButtonState reads Submit 2 with two drafts and is disabled with none", { timeout: 5000 }, () => {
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

test("undoButtonState shows the newest step label and disables when empty or busy", { timeout: 5000 }, () => {
  assert.deepEqual(undoButtonState(null), {
    stepId: null,
    label: "Undo",
    disabled: true,
  });

  assert.deepEqual(
    undoButtonState({ id: 7, who: "window", label: "dissolve speed 4 -> 6" }),
    {
      stepId: 7,
      label: "Undo: dissolve speed 4 -> 6",
      disabled: false,
    },
  );

  assert.deepEqual(
    undoButtonState({ id: 7, who: "window", label: "dissolve speed 4 -> 6" }, true),
    {
      stepId: 7,
      label: "Undo: dissolve speed 4 -> 6",
      disabled: true,
    },
  );
});
