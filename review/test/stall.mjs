// Test aid, not a test: this process's main thread is busy for STALL_MS (150 by default) of every STALL_MS + 20 ms, as
// on an overloaded machine. A test that passes alone and fails with this is one that measures the machine's speed.
// Child processes get it too. From review/, with the full path of this file:
//   NODE_OPTIONS="--import file:///<path>/review/test/stall.mjs" node --test test/watch.test.mts
const busy = Number(process.env.STALL_MS ?? 150);
setInterval(() => {
  const end = performance.now() + busy;
  while (performance.now() < end);
}, 20).unref();
