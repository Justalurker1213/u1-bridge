"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { nextRpcId } = require("../lib/printer");

test("JSON-RPC ids are unique integers (the U1 camera rejects anything else, traps.md #173)", () => {
  const ids = Array.from({ length: 1000 }, () => nextRpcId());
  assert.ok(ids.every(Number.isSafeInteger));
  assert.strictEqual(new Set(ids).size, ids.length);
  for (let i = 1; i < ids.length; i++) assert.ok(ids[i] > ids[i - 1]);
});
