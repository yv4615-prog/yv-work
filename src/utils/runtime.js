"use strict";

class BoundedTtlMap extends Map {
  constructor({ maxEntries = 10000, ttlMs = 10 * 60 * 1000 } = {}) {
    super();
    if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new TypeError("maxEntries must be a positive integer");
    if (!Number.isFinite(ttlMs) || ttlMs < 1) throw new TypeError("ttlMs must be positive");
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  prune(now = Date.now()) {
    for (const [key, entry] of super.entries()) {
      if (entry.expiresAt <= now) super.delete(key);
    }
  }

  set(key, value) {
    const now = Date.now();
    this.prune(now);
    if (super.has(key)) super.delete(key);
    while (super.size >= this.maxEntries) {
      const oldest = super.keys().next().value;
      if (oldest === undefined) break;
      super.delete(oldest);
    }
    super.set(key, { value, expiresAt: now + this.ttlMs });
    return this;
  }

  get(key) {
    const entry = super.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      super.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  get size() {
    this.prune();
    return super.size;
  }

  *entries() {
    this.prune();
    for (const [key, entry] of super.entries()) yield [key, entry.value];
  }

  *values() {
    for (const [, value] of this.entries()) yield value;
  }

  *[Symbol.iterator]() {
    yield* this.entries();
  }
}

function createBoundedTtlMap(options) {
  return new BoundedTtlMap(options);
}

function createKeyedQueue({ maxKeys = 10000, maxPendingPerKey = 4 } = {}) {
  if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new TypeError("maxKeys must be a positive integer");
  if (!Number.isInteger(maxPendingPerKey) || maxPendingPerKey < 1) {
    throw new TypeError("maxPendingPerKey must be a positive integer");
  }

  const queues = new Map();

  return {
    run(key, task) {
      const safeKey = String(key || "").trim().slice(0, 128);
      if (!safeKey || typeof task !== "function") return null;

      let entry = queues.get(safeKey);
      if (!entry) {
        if (queues.size >= maxKeys) return null;
        entry = { tail: Promise.resolve(), pending: 0 };
        queues.set(safeKey, entry);
      }
      if (entry.pending >= maxPendingPerKey) return null;

      entry.pending += 1;
      const result = entry.tail.then(task);
      entry.tail = result.then(() => undefined, () => undefined);

      const cleanup = () => {
        entry.pending -= 1;
        if (entry.pending === 0 && queues.get(safeKey) === entry) queues.delete(safeKey);
      };
      result.then(cleanup, cleanup);
      return result;
    },
    get size() {
      return queues.size;
    },
    pendingFor(key) {
      return queues.get(String(key || "").trim())?.pending || 0;
    }
  };
}

function createIdempotencyGuard({ ttlMs = 120000, maxEntries = 20000, now = Date.now } = {}) {
  if (!Number.isFinite(ttlMs) || ttlMs < 1000) {
    throw new TypeError("ttlMs must be at least 1000");
  }
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TypeError("maxEntries must be a positive integer");
  }
  if (typeof now !== "function") {
    throw new TypeError("now must be a function");
  }

  const entries = new Map();

  function pruneExpired(currentTime) {
    for (const [key, expiresAt] of entries) {
      if (expiresAt > currentTime) break;
      entries.delete(key);
    }
  }

  return {
    claim(scope, identifier) {
      const safeScope = String(scope || "").trim().slice(0, 64);
      const safeIdentifier = String(identifier || "").trim().slice(0, 128);
      if (!safeScope || !safeIdentifier) return false;

      const currentTime = now();
      pruneExpired(currentTime);
      const key = `${safeScope}:${safeIdentifier}`;
      if (entries.has(key)) return false;
      if (entries.size >= maxEntries) return false;

      entries.set(key, currentTime + ttlMs);
      return true;
    },
    // A claim whose processing failed before an answer was sent must not
    // block a retry of the same recording (prompt loop in a live call).
    release(scope, identifier) {
      const safeScope = String(scope || "").trim().slice(0, 64);
      const safeIdentifier = String(identifier || "").trim().slice(0, 128);
      if (!safeScope || !safeIdentifier) return false;
      return entries.delete(`${safeScope}:${safeIdentifier}`);
    },
    get size() {
      return entries.size;
    }
  };
}

module.exports = { BoundedTtlMap, createBoundedTtlMap, createKeyedQueue, createIdempotencyGuard };
