/**
 * The ui/ layer (astryx) stood in by plain elements, for the tests that run a settings component with a hook runtime of their own
 * (a fake `useState`, no renderer): the component is what they look at, not astryx. The stand-ins keep the text, the state and the
 * attributes a test reads (a disabled button, a tone, a live region), and they are function components so a test that expands a tree
 * calls them in place. Used as an esbuild plugin: `plugins: [uiStandIn()]`.
 */
export const UI_STAND_IN = `const React = require('react'), h = React.createElement;
export const Button = ({ children, label, disabled, className, onClick, type = 'button', title, variant }) => h('button', { type, className, disabled, onClick, title, 'data-variant': variant }, children ?? label);
const dataOf = props => Object.fromEntries(Object.entries(props).filter(([name]) => name.startsWith('data-')));
export const StatusNote = ({ tone, title, children, live, ...rest }) => h('div', { ...dataOf(rest), 'data-tone': tone, role: live === 'off' ? undefined : live ? (live === 'assertive' ? 'alert' : 'status') : tone === 'error' ? 'alert' : tone === 'done' ? 'status' : undefined }, title ? h('strong', null, title) : null, children);
export const StatusMark = ({ tone, label, live, className, ...rest }) => h('span', { ...dataOf(rest), className, 'data-tone': tone, role: live ? (live === 'assertive' ? 'alert' : 'status') : undefined }, label);
export const EmptyState = ({ title, description, actions }) => h('div', { className: 'empty-state' }, h('h2', null, title), description ? h('p', null, description) : null, actions);
export const InfoTip = ({ children }) => h('span', { className: 'info-tip' }, children);
export const Switch = ({ checked, label, onChange, disabled }) => h('button', { type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, disabled, onClick: () => onChange?.(!checked) });
export const TextInput = ({ label, value }) => h('input', { type: 'text', 'aria-label': label, value, readOnly: true });
export const Select = () => h('select');`;

/** Resolves the settings components' `../ui` (and `./ui`, `../../ui`) import to the stand-ins. */
export function uiStandIn() {
  return { name: 'ui-stand-in', setup(builder) {
    builder.onResolve({ filter: /^(?:\.\.?\/)+ui$/ }, () => ({ path: 'ui', namespace: 'ui-stand-in' }));
    // resolveDir: the stand-in's own `require('react')` must resolve from the repository (a test that bundles with no `external` list needs it).
    builder.onLoad({ filter: /.*/, namespace: 'ui-stand-in' }, () => ({ loader: 'js', contents: UI_STAND_IN, resolveDir: new URL('../ui/', import.meta.url).pathname }));
  } };
}
