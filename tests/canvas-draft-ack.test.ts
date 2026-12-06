import assert from "node:assert/strict";
import test from "node:test";
import { initialState, reducer } from "../ui/src/hooks/canvasAnnotationHelpers.ts";

test("an old save acknowledgement cannot mark a newer drawing saved", () => {
  const saved = { paths: [], boxes: [], memos: [] };
  let state = reducer(initialState, { type: "START_PATH", point: { x: 0.1, y: 0.1 } });
  state = reducer(state, { type: "ADD_POINT", point: { x: 0.3, y: 0.3 } });
  state = reducer(state, { type: "END_PATH" });
  state = reducer(state, { type: "MARK_SAVED", payload: saved });
  assert.equal(state.isDirty, true);
  const latest = { paths: state.paths, boxes: state.boxes, memos: state.memos };
  assert.equal(reducer(state, { type: "MARK_SAVED", payload: latest }).isDirty, false);
});

test("a save acknowledgement does not clear an in-progress stroke", () => {
  const saved = { paths: [], boxes: [], memos: [] };
  const state = reducer(initialState, { type: "START_PATH", point: { x: 0.2, y: 0.2 } });
  assert.equal(reducer(state, { type: "MARK_SAVED", payload: saved }).isDirty, true);
});

test("late draft loading preserves edits while explicit loading still replaces them", () => {
  const state = reducer(initialState, { type: "START_PATH", point: { x: 0.2, y: 0.2 } });
  const completed = reducer(reducer(state, { type: "ADD_POINT", point: { x: 0.4, y: 0.4 } }), { type: "END_PATH" });
  const saved = { paths: completed.paths, boxes: completed.boxes, memos: completed.memos };
  assert.equal(reducer(state, { type: "LOAD_DRAFT", payload: saved }), state);
  assert.equal(reducer(state, { type: "LOAD", payload: saved }).isDirty, false);
  const restored = reducer(initialState, { type: "LOAD_DRAFT", payload: saved });
  assert.equal(restored.isDirty, false);
  assert.equal(restored.paths.length, 1);
});

test('completing a saved version cannot clear later strokes or an in-progress drawing', () => {
  const saved = { paths: [], boxes: [], memos: [] };
  const drawing = reducer(initialState, { type: 'START_PATH', point: { x: 0.2, y: 0.2 } });
  assert.equal(reducer(drawing, { type: 'RESET_LOCAL', payload: saved }), drawing);
  const completed = reducer(reducer(drawing, { type: 'ADD_POINT', point: { x: 0.4, y: 0.4 } }), { type: 'END_PATH' });
  assert.equal(reducer(completed, { type: 'RESET_LOCAL', payload: saved }), completed);
  const latest = { paths: completed.paths, boxes: completed.boxes, memos: completed.memos };
  assert.equal(reducer(completed, { type: 'RESET_LOCAL', payload: latest }).paths.length, 0);
});
