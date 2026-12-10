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

test("a caller that checks out is gone at once, also in the window's first 45 s, and no longer shown; a check-in with the same id makes it live again", () => {
  let now = 1_000_000;
  const link = createAgentLink({ now: () => now }); // a window that has just started
  const { caller } = link.checkin(undefined, true);
  assert.deepEqual(link.status(), { connected: true, push: true });
  assert.equal(link.isGone(caller), false);
  assert.equal(link.checkout(caller).changed, true, "what the window shows moved");
  assert.equal(link.isGone(caller), true, "gone at once, though the window has been up 0 s");
  assert.equal(link.isConnected(caller), false);
  assert.deepEqual(link.status(), { connected: false, push: false });
  assert.equal(link.checkout(caller).changed, false, "a repeated check-out changes nothing");
  link.checkout("agent-old"); // an id this window never heard from (it restarted since)
  assert.equal(link.isGone("agent-old"), true, "gone at once too");
  link.touch(caller); // a call that raced the check-out does not bring it back
  assert.equal(link.isGone(caller), true);
  now += 1_000;
  assert.equal(link.checkin(caller, false).changed, true);
  assert.equal(link.isGone(caller), false, "a check-in with the same id makes it live again");
  assert.equal(link.isConnected(caller), true);
  assert.deepEqual(link.status(), { connected: true, push: false });
});

test("a caller's own calls are a sign of life: not gone for 45 s after its last call, though the window does not show it connected", () => {
  let now = 1_000_000;
  const link = createAgentLink({ now: () => now });
  now += 60_000; // the window has been up a minute
  assert.equal(link.isGone("script-x"), true, "never heard from: gone");
  link.touch("script-x");
  assert.equal(link.isGone("script-x"), false, "its own call: live");
  assert.equal(link.isConnected("script-x"), true, "heard from within 45 s");
  assert.deepEqual(link.status(), { connected: false, push: false }, "what the window shows is check-ins only");
  now += CONNECTED_MS - 1;
  link.status();
  assert.equal(link.isGone("script-x"), false);
  now += 1;
  assert.equal(link.isGone("script-x"), true, "45 s after its last call");
  assert.equal(link.isConnected("script-x"), false);
  const { caller } = link.checkin(undefined, false);
  now += 30_000;
  link.touch(caller);
  now += 30_000;
  assert.equal(link.isGone(caller), false, "a call after the last check-in counts too");
  assert.equal(link.status().connected, false, "but the window shows it by its check-ins");
});

test("without a clock passed in the link keeps time by a monotonic clock: a wall-clock jump neither ends a live caller nor shows it gone", (t) => {
  let wall = Date.now();
  t.mock.method(Date, "now", () => wall);
  const link = createAgentLink();
  const { caller } = link.checkin(undefined, false);
  wall += 3_600_000; // the system clock is set an hour ahead
  assert.equal(link.isGone(caller), false);
  assert.equal(link.status().connected, true);
  wall -= 7_200_000; // and back two hours
  link.checkin(caller, false);
  assert.equal(link.isGone(caller), false);
});
