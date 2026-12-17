import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { Area, Project, Tag, Task, ViewType } from "../src/types.ts";
import {
  collectViewFilterOptions,
  collectViewFilterTags,
  filterTasksByTag,
  filterTasksByViewOption,
  getViewFilterCreatePreset,
  isTagFilterableView,
  makeViewFilterKey,
  parseViewFilterKey,
  resolveSelectedViewFilterKey,
  resolveSelectedViewTagId,
  toggleViewFilterSelection,
  toggleViewTagSelection,
} from "../src/utils/viewTagFilter.ts";

function task(
  id: string,
  opts: Partial<Pick<Task, "tags" | "projectId" | "areaId">> = {},
): Task {
  return {
    id,
    title: id,
    notes: "",
    status: "todo",
    priority: "none",
    created: 1,
    updated: 1,
    tags: opts.tags ?? [],
    projectId: opts.projectId,
    areaId: opts.areaId,
    order: 0,
  };
}

function project(id: string, name: string, order: number, areaId?: string): Project {
  return {
    id,
    name,
    notes: "",
    areaId,
    status: "active",
    created: 1,
    updated: 1,
    order,
    headings: [],
  };
}

function area(id: string, name: string, order: number): Area {
  return { id, name, order };
}

function tag(id: string, name: string, order: number, parentId?: string, color?: string): Tag {
  return { id, name, order, parentId, color };
}

test("enables category filter bar on all six standard sidebar views only", () => {
  const enabled: ViewType[] = ["inbox", "today", "upcoming", "anytime", "someday", "log"];
  const disabled: ViewType[] = ["projects", "areas", "tags", "project", "area", "tag", "search"];

  for (const view of enabled) assert.equal(isTagFilterableView(view), true, view);
  for (const view of disabled) assert.equal(isTagFilterableView(view), false, view);
});

test("collects only tags present in current view tasks in sidebar tree order", () => {
  const allTags = [
    tag("t-work", "工作", 1),
    tag("t-urgent", "紧急", 0, "t-work"),
    tag("t-home", "生活", 0),
    tag("t-unused", "未用", 2),
    tag("t-orphan", "孤立子标签", 3, "missing-parent"),
  ];
  const viewTasks = [
    task("1", { tags: ["t-urgent", "deleted-tag"] }),
    task("2", { tags: ["t-home", "t-orphan"] }),
  ];

  assert.deepEqual(
    collectViewFilterTags(viewTasks, allTags).map((item) => item.id),
    ["t-home", "t-urgent", "t-orphan"],
  );
});

test("returns empty list when no tasks in view carry existing tags", () => {
  const allTags = [tag("t1", "工作", 0)];
  assert.deepEqual(collectViewFilterTags([task("1")], allTags), []);
  assert.deepEqual(collectViewFilterTags([task("1", { tags: ["unknown"] })], allTags), []);
});

test("handles cyclic parent tag references safely without dropping used tags", () => {
  const allTags = [
    tag("a", "A", 0, "b"),
    tag("b", "B", 1, "a"),
  ];
  assert.deepEqual(
    collectViewFilterTags([task("1", { tags: ["b"] })], allTags).map((item) => item.id),
    ["b"],
  );
});

test("collects project, area, and tag capsules without redundant single-project parent area", () => {
  const projects = [
    project("p-veuam", "VEUAM", 0, "a-work"),
    project("p-brand", "叠应 | 品牌筹备", 1, "a-work"),
  ];
  const areas = [
    area("a-work", "工作", 0),
    area("a-ideas", "想法", 1),
    area("a-unused", "运动", 2),
  ];
  const tags = [
    tag("t-important", "重要", 0, undefined, "#ef4444"),
    tag("t-bug", "BUG", 1, undefined, "#8b5cf6"),
  ];

  // Matches user's Anytime view: tasks in 叠应 | 品牌筹备 (under 工作) + direct tasks in 想法, no tags
  const anytimeTasks = [
    task("1", { projectId: "p-brand" }),
    task("2", { areaId: "a-ideas" }),
    task("3", { projectId: "p-brand" }),
  ];
  const options = collectViewFilterOptions(anytimeTasks, { projects, areas, tags });
  assert.deepEqual(
    options.map((o) => `${o.kind}:${o.name}`),
    ["project:叠应 | 品牌筹备", "area:想法"],
  );

  // When a second project under 工作 appears AND a task carries a tag:
  // projects -> areas (including 工作 because >=2 projects) -> tags
  const mixedTasks = [
    ...anytimeTasks,
    task("4", { projectId: "p-veuam", tags: ["t-important"] }),
  ];
  const mixedOptions = collectViewFilterOptions(mixedTasks, { projects, areas, tags });
  assert.deepEqual(
    mixedOptions.map((o) => `${o.kind}:${o.name}`),
    ["project:VEUAM", "project:叠应 | 品牌筹备", "area:工作", "area:想法", "tag:重要"],
  );
  assert.equal(mixedOptions[4].color, "#ef4444");
});

test("includes parent area when it has direct tasks alongside one project and filters both", () => {
  const projects = [project("p-brand", "叠应 | 品牌筹备", 0, "a-work")];
  const areas = [area("a-work", "工作", 0), area("a-ideas", "想法", 1)];
  const tags = [tag("t-important", "重要", 0)];
  const viewTasks = [
    task("1", { projectId: "p-brand" }),
    task("2", { areaId: "a-work" }),
    task("3", { areaId: "a-ideas", tags: ["t-important"] }),
    task("4", { projectId: "deleted-project", areaId: "a-ideas" }),
  ];

  const options = collectViewFilterOptions(viewTasks, { projects, areas, tags });
  assert.deepEqual(
    options.map((o) => o.key),
    ["project:p-brand", "area:a-work", "area:a-ideas", "tag:t-important"],
  );

  assert.deepEqual(
    filterTasksByViewOption(viewTasks, makeViewFilterKey("project", "p-brand"), projects).map((t) => t.id),
    ["1"],
  );
  assert.deepEqual(
    filterTasksByViewOption(viewTasks, makeViewFilterKey("area", "a-work"), projects).map((t) => t.id),
    ["1", "2"],
  );
  assert.deepEqual(
    filterTasksByViewOption(viewTasks, makeViewFilterKey("area", "a-ideas"), projects).map((t) => t.id),
    ["3", "4"],
  );
  assert.deepEqual(
    filterTasksByViewOption(viewTasks, makeViewFilterKey("tag", "t-important"), projects).map((t) => t.id),
    ["3"],
  );
  assert.deepEqual(
    filterTasksByViewOption(viewTasks, undefined, projects).map((t) => t.id),
    ["1", "2", "3", "4"],
  );
});

test("resolves, toggles, parses filter keys and derives create presets cleanly", () => {
  const options = [
    { key: "project:p1", kind: "project" as const, id: "p1", name: "P1" },
    { key: "area:a1", kind: "area" as const, id: "a1", name: "A1" },
    { key: "tag:t:1", kind: "tag" as const, id: "t:1", name: "T1" },
  ];

  assert.deepEqual(parseViewFilterKey("tag:t:1"), { kind: "tag", id: "t:1" });
  assert.equal(parseViewFilterKey("invalid"), null);
  assert.equal(resolveSelectedViewFilterKey("area:a1", options), "area:a1");
  assert.equal(resolveSelectedViewFilterKey("project:missing", options), undefined);
  assert.equal(toggleViewFilterSelection(undefined, "project:p1"), "project:p1");
  assert.equal(toggleViewFilterSelection("project:p1", "area:a1"), "area:a1");
  assert.equal(toggleViewFilterSelection("area:a1", "area:a1"), undefined);

  assert.deepEqual(getViewFilterCreatePreset("anytime", "project:p1"), { projectId: "p1" });
  assert.deepEqual(getViewFilterCreatePreset("today", "area:a1"), { areaId: "a1" });
  assert.deepEqual(getViewFilterCreatePreset("inbox", "tag:t1"), { tags: ["t1"] });
  assert.deepEqual(getViewFilterCreatePreset("inbox", "project:p1"), {});
  assert.deepEqual(getViewFilterCreatePreset("log", "tag:t1"), {});
  assert.deepEqual(getViewFilterCreatePreset("area", "project:p1"), {});
});

test("retains tag-only helper compatibility", () => {
  const allTags = [tag("t1", "工作", 0), tag("t2", "学习", 1)];
  const viewTasks = [task("1", { tags: ["t1"] }), task("2", { tags: ["t1", "t2"] }), task("3")];

  assert.deepEqual(filterTasksByTag(viewTasks, undefined).map((t) => t.id), ["1", "2", "3"]);
  assert.deepEqual(filterTasksByTag(viewTasks, "t1").map((t) => t.id), ["1", "2"]);
  assert.equal(resolveSelectedViewTagId("t1", allTags), "t1");
  assert.equal(resolveSelectedViewTagId("removed", allTags), undefined);
  assert.equal(toggleViewTagSelection("t1", "t1"), undefined);
});

test("TaskList and TaskCard wire the unified category filter bar and create presets", () => {
  const taskList = readFileSync(new URL("../src/components/TaskList.svelte", import.meta.url), "utf8");
  const taskCard = readFileSync(new URL("../src/components/TaskCard.svelte", import.meta.url), "utf8");

  assert.match(taskList, /isTagFilterableView\(view\) && viewFilterOptions\.length > 0/);
  assert.match(taskList, /aria-label="分类筛选"/);
  assert.match(taskList, /toggleViewFilterSelection\(selectedViewFilterKey,\s*option\.key\)/);
  assert.match(taskList, /presetTags=\{createFilterPreset\.tags\}/);
  assert.match(taskList, /presetProjectId=\{createFilterPreset\.projectId\}/);
  assert.match(taskList, /presetAreaId=\{createFilterPreset\.areaId\}/);
  assert.match(taskCard, /export let presetTags:/);
  assert.match(taskCard, /export let presetProjectId:/);
  assert.match(taskCard, /export let presetAreaId:/);
});
