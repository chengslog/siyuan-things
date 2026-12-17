import assert from "node:assert/strict";
import test from "node:test";

import { compareProjectRows, completionRank, moveProjectGroup, normalizeProjectGroupOrder } from "../src/utils/projectGrouping.ts";

test("legacy projects default to the same leading ungrouped section as new projects", () => {
  const headings = [
    { id: "second", order: 1 },
    { id: "first", order: 0 },
  ];

  assert.deepEqual(normalizeProjectGroupOrder(headings), ["none", "first", "second"]);
});

test("persisted ordering keeps active group movable and cleans invalid or duplicate ids", () => {
  const headings = [
    { id: "first", order: 0 },
    { id: "second", order: 1 },
    { id: "new", order: 2 },
  ];

  assert.deepEqual(
    normalizeProjectGroupOrder(headings, ["none", "second", "missing", "second", "new", "first"]),
    ["none", "second", "new", "first"],
  );
});

test("previously prepended headings keep their persisted position", () => {
  const headings = [
    { id: "new", order: 0 },
    { id: "first", order: 1 },
  ];
  const previousOrder = normalizeProjectGroupOrder([{ id: "first", order: 0 }], ["none", "first"]);

  assert.deepEqual(normalizeProjectGroupOrder(headings, ["new", ...previousOrder]), ["new", "none", "first"]);
});

test("project completion appends below manual done order, reopening stays in the open prefix", () => {
  const rows = ["a", "b", "c", "d", "e"].map((id, order) => ({
    id, order, created: 1, status: order % 2 ? "done" : "todo",
  }));
  const ids = () => [...rows].sort(compareProjectRows).map(row => row.id);
  assert.deepEqual(ids(), ["a", "c", "e", "b", "d"]);
  rows[0].order = completionRank(0, 3)!;
  rows[0].status = "done";
  assert.deepEqual(ids(), ["c", "e", "b", "d", "a"]);
  rows[0].status = "todo";
  assert.deepEqual(ids().slice(-2), ["b", "d"]);
  assert.equal(completionRank(8, 5), undefined);
  assert.equal(completionRank(2), undefined);
  assert.equal(completionRank(2, 2), 3);
});

test("moves the active group before a populated heading group", () => {
  assert.deepEqual(
    moveProjectGroup(["group-1", "group-2", "none"], "none", "group-2", "before"),
    ["group-1", "none", "group-2"],
  );
});
