import assert from "node:assert/strict";
import { test } from "node:test";
import { explainToEnd } from "../shared/explain.ts";

test("explainToEnd keeps waiting until the answer arrives", async () => {
  const waits = [];
  const replies = [{ answer: null }, { answer: null }, { answer: "답" }];
  const result = await explainToEnd(
    async () => ({ answer: null }),
    async (input) => {
      waits.push(input.requestId);
      return replies.shift();
    },
    { requestId: "r1" },
  );
  assert.deepEqual(result, { answer: "답" });
  assert.deepEqual(waits, ["r1", "r1", "r1"]);
});

test("explainToEnd returns a quick answer without waiting", async () => {
  const result = await explainToEnd(
    async () => ({ answer: "바로" }),
    async () => assert.fail("should not wait"),
    { requestId: "r2" },
  );
  assert.deepEqual(result, { answer: "바로" });
});
