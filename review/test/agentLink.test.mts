import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECTED_MS, createAgentLink } from "../src/agentLink.mts";

test("a caller is gone only once 45 s pass without a check-in; a check-in with the same id makes it live again", () => {
  let now = 1_000_000;
  const link = createAgentLink({ now: () => now });
  now += CONNECTED_MS; // the window has been up long enough to judge
  const { caller } = link.checkin(undefined, false);
  assert.equal(link.isGone(caller), false);
  assert.equal(link.isConnected(caller), true);
  now += CONNECTED_MS - 1;
  assert.equal(link.isGone(caller), false, "44.999 s after the last check-in it is still connected");
  assert.equal(link.isConnected(caller), true);
  now += 1;
  assert.equal(link.isGone(caller), true, "45 s without a check-in: gone");
  assert.equal(link.isConnected(caller), false);
  link.status(); // prunes the stale caller from the map
  assert.equal(link.isGone(caller), true, "still gone once the window has forgotten it");
  assert.equal(link.checkin(caller, false).caller, caller);
  assert.equal(link.isGone(caller), false, "a check-in with the same id makes it live again");
  assert.equal(link.isConnected(caller), true);
});

test("after a window restart an unseen caller is not gone until the window has been up 45 s; one that checks in again stays live", () => {
  let now = 5_000_000;
  const link = createAgentLink({ now: () => now }); // a window that has just started
  assert.equal(link.isGone("agent-old"), false, "unseen at start: not gone");
  assert.equal(link.isConnected("agent-old"), false, "and not known to be connected either");
  now += 10_000;
  link.checkin("agent-live", false); // a live MCP server re-checks-in with its old id within 15 s
  now += CONNECTED_MS - 10_001;
  assert.equal(link.isGone("agent-old"), false, "44.999 s after the start: still not gone");
  now += 1;
  assert.equal(link.isGone("agent-old"), true, "the window has been up 45 s and never heard from it: gone");
  assert.equal(link.isGone("agent-live"), false, "the one that checked in is live");
  assert.equal(link.isConnected("agent-live"), true);
  now += 10_000;
  assert.equal(link.isGone("agent-live"), true, "45 s after its last check-in it is gone too");
});
