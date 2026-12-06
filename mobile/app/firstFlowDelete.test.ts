import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flowReducer, initialFlowState, type FlowState, type WorkItem } from './firstFlow';

const first: WorkItem = { id: 'trial-1', sourceId: 'trial-1', path: 'file:///works/one.png', trial: true, faceCard: 'open' };
const second: WorkItem = { id: 'trial-2', sourceId: 'trial-2', path: 'file:///works/two.png', trial: true };

test('deleteItem removes the target item, its routes across all stacks, and matching pointers', () => {
  const state: FlowState = {
    ...initialFlowState,
    tab: 'library',
    items: [first, second],
    stacks: {
      style: [{ kind: 'result', itemId: first.id }, { kind: 'result', itemId: second.id }],
      edit: [{ kind: 'result', itemId: first.id }],
      library: [{ kind: 'result', itemId: second.id }, { kind: 'result', itemId: first.id }],
    },
    newResult: first.id,
    sessionFaceCardId: first.id,
    stylePhotoPath: first.path,
  };

  const next = flowReducer(state, { type: 'deleteItem', itemId: first.id });

  assert.deepEqual(next.items, [second]);
  assert.deepEqual(next.stacks.style, [{ kind: 'result', itemId: second.id }]);
  assert.deepEqual(next.stacks.edit, []);
  assert.deepEqual(next.stacks.library, [{ kind: 'result', itemId: second.id }]);
  assert.equal(next.newResult, null);
  assert.equal(next.sessionFaceCardId, null);
  assert.equal(next.stylePhotoPath, null);
});

test('deleteItem preserves unrelated items, routes, and non-matching pointers', () => {
  const state: FlowState = {
    ...initialFlowState,
    tab: 'library',
    items: [first, second],
    stacks: {
      style: [{ kind: 'result', itemId: first.id }],
      edit: [{ kind: 'result', itemId: second.id }],
      library: [{ kind: 'result', itemId: first.id }],
    },
    newResult: first.id,
    sessionFaceCardId: first.id,
    stylePhotoPath: first.path,
  };

  const next = flowReducer(state, { type: 'deleteItem', itemId: second.id });

  assert.deepEqual(next.items, [first]);
  assert.deepEqual(next.stacks.style, [{ kind: 'result', itemId: first.id }]);
  assert.deepEqual(next.stacks.edit, []);
  assert.deepEqual(next.stacks.library, [{ kind: 'result', itemId: first.id }]);
  assert.equal(next.newResult, first.id);
  assert.equal(next.sessionFaceCardId, first.id);
  assert.equal(next.stylePhotoPath, first.path);
});
