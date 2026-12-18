import { describe, expect, it } from "vitest";
import { publicMuseText, readMuseChoices } from "../src/shared/museChoices";
import { normaliseHistory } from "../src/shared/gateway/events";
import { HistoryResult } from "../src/shared/gateway/bridge";
import { autonomousFollowup } from "../src/shared/employee/tasks";
const widget = { kind: "option", widget_id: "widget-private", data: { options: ["Gentle spin", "Camera push-in", "Still image"] } };
describe("H53-04 verified Muse choices", () => {
 it("normalises the measured history payload and carries labels across the validated bridge without Muse ids", () => {
  const history = normaliseHistory({ result: { chat_events: [{ event_name: "message.user", display_text: "animate" }, { event_name: "message.assistant", display_text: "Pick one", display_text_ready: true, payload: { status: "completed", widgets: [widget] } }] } });
  const parsed = HistoryResult.parse({ status: 200, history, reset: null });
  expect(parsed.history!.turns[0].choices).toEqual([{ options: widget.data.options }]);
  expect(JSON.stringify(parsed.history!.turns[0].choices)).not.toContain("widget-private");
 });
 it("does not invent choices from prose; rejects unsupported or oversized widgets", () => {
  expect(readMuseChoices("choose A or B?")).toEqual([]);
  expect(readMuseChoices([{ ...widget, kind: "code" }, { kind: "option", data: { options: [null] } }, { kind: "option", data: { options: ["a".repeat(2001)] } }])).toEqual([]);
  expect(publicMuseText("Pick one\n[[hatch_widget:widget-private]]")).toBe("Pick one");
 });
 it("H53-05 sends a scoped decision request, never assumes the first choice; off, budget and lost conversation stop", () => {
  const q = { enabled: true, count: 0, request: "A gentle animation", choices: [{ options: widget.data.options }], sameConversation: true };
  expect(autonomousFollowup(q)).toContain(q.request);
  expect(autonomousFollowup(q)).toContain(JSON.stringify(widget.data.options));
  expect(autonomousFollowup({ ...q, enabled: false })).toBeNull();
  expect(autonomousFollowup({ ...q, count: 6 })).toBeNull();
  expect(autonomousFollowup({ ...q, sameConversation: false })).toBeNull();
  expect(autonomousFollowup({ ...q, choices: [] })).toBeNull();
 });
});
