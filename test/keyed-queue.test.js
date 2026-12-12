const test = require("node:test");
const assert = require("node:assert/strict");
const { createKeyedQueue } = require("../src/utils/runtime");

test("requests for the same key run sequentially", async () => {
  const queue = createKeyedQueue();
  const order = [];
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });

  const first = queue.run("0501234567", async () => {
    order.push("first-start");
    await gate;
    order.push("first-end");
    return 1;
  });
  const second = queue.run("0501234567", async () => {
    order.push("second");
    return 2;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["first-start"]);
  releaseFirst();
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  assert.deepEqual(order, ["first-start", "first-end", "second"]);
  assert.equal(queue.size, 0);
});

test("different keys can run concurrently", async () => {
  const queue = createKeyedQueue();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = queue.run("caller-a", () => gate);
  const second = queue.run("caller-b", async () => "done");
  assert.equal(await second, "done");
  release("first");
  assert.equal(await first, "first");
});

test("queue bounds pending requests per caller and recovers after task failure", async () => {
  const queue = createKeyedQueue({ maxPendingPerKey: 2 });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = queue.run("caller", () => gate);
  const second = queue.run("caller", async () => "second");
  assert.equal(queue.run("caller", async () => "overflow"), null);
  release("first");
  assert.deepEqual(await Promise.all([first, second]), ["first", "second"]);

  await assert.rejects(queue.run("caller", async () => { throw new Error("expected"); }), /expected/);
  assert.equal(await queue.run("caller", async () => "recovered"), "recovered");
  assert.equal(queue.size, 0);
});

test("invalid keys and tasks are rejected", () => {
  const queue = createKeyedQueue();
  assert.equal(queue.run("", async () => true), null);
  assert.equal(queue.run("caller", null), null);
});
