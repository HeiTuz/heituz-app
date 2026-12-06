import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({ entryPoints: ['ui/src/components/controls/Select.tsx'], bundle: true,
  write: false, format: 'esm', platform: 'node', jsx: 'automatic' });
const { Select } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

function control(props) {
  return Select(props).props.children;
}

test('native select preserves declared grouped options and blocks stale/disabled changes', () => {
  const changes = [];
  const props = { groups: [{ label: 'model', items: [
    { value: '1K', label: '1K', sub: '1024×1024' },
    { value: '2K', label: '2K', disabled: true },
  ] }], value: '4K', ariaLabel: '해상도', onChange: value => changes.push(value) };
  const select = control(props);
  assert.equal(select.type, 'select');
  assert.equal(select.props.value, '');
  assert.equal(select.props['aria-label'], '해상도');
  const placeholder = select.props.children[0];
  assert.equal(placeholder.props.disabled, true);
  for (const value of ['4K', '2K', '1K']) select.props.onChange({ target: { value } });
  assert.deepEqual(changes, ['1K']);
  const group = select.props.children[1][0];
  assert.equal(group.type, 'optgroup');
  assert.equal(group.props.children[0].props.children.join(''), '1K · 1024×1024');
  assert.equal(control({ ...props, value: '1K' }).props.value, '1K');
});

test('empty and wholly disabled lists disable the native control', () => {
  const onChange = () => assert.fail('선택을 전달하면 안 됨');
  assert.equal(control({ items: [], value: 'old', onChange }).props.disabled, true);
  assert.equal(control({ items: [{ value: 'old', label: 'old', disabled: true }], value: 'old', onChange }).props.disabled, true);
});

const numberCompiled = await build({ entryPoints: ['ui/src/components/controls/NumberSelect.tsx'],
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic' });
const { NumberSelect } = await import(`data:text/javascript;base64,${Buffer.from(numberCompiled.outputFiles[0].text).toString('base64')}`);

test('numeric choices preserve fractional steps, both endpoints, and numeric callbacks', () => {
  const changes = [];
  const select = NumberSelect({ min: 0.006, max: 0.06, step: 0.002, value: 0.02,
    ariaLabel: '브러시 크기', onChange: value => changes.push(value) });
  assert.equal(select.props.items.length, 28);
  assert.equal(select.props.items[0].value, '0.006');
  assert.equal(select.props.items.at(-1).value, '0.06');
  assert.equal(new Set(select.props.items.map(item => item.value)).size, 28);
  select.props.onChange('0.06');
  assert.deepEqual(changes, [0.06]);
  assert.equal(NumberSelect({ min: 0, max: 1, step: 0.05, value: 0.75,
    ariaLabel: '강도', onChange() {} }).props.items.length, 21);
});
