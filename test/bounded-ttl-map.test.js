const test = require("node:test");
const assert = require("node:assert/strict");
const { createBoundedTtlMap } = require("../src/utils/runtime");

test("bounded TTL map evicts the least recently inserted entry at capacity", () => {
  const map = createBoundedTtlMap({ maxEntries: 2, ttlMs: 60000 });
  map.set("a", 1).set("b", 2);
  map.set("c", 3);
  assert.equal(map.has("a"), false);
  assert.equal(map.get("b"), 2);
  assert.equal(map.get("c"), 3);
  assert.equal(map.size, 2);
});

test("bounded TTL map removes expired entries on access and iteration", async () => {
  const map = createBoundedTtlMap({ maxEntries: 5, ttlMs: 10 });
  map.set("a", "value");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(map.get("a"), undefined);
  map.set("b", 2);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([...map.entries()], []);
  assert.equal(map.size, 0);
});

test("bounded TTL map supports Map-compatible iteration and deletion", () => {
  const map = createBoundedTtlMap({ maxEntries: 3, ttlMs: 60000 });
  map.set("a", 1).set("b", 2);
  assert.deepEqual([...map], [["a", 1], ["b", 2]]);
  assert.deepEqual([...map.values()], [1, 2]);
  assert.equal(map.delete("a"), true);
  assert.equal(map.has("a"), false);
});
