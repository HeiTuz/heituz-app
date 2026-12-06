import type { Plugin } from "esbuild";

/**
 * A just-enough hooks runtime for the retouch hooks under test. State lives in slots by call order, so a test calls the hook
 * again after every change to read it, the way a render would. `begin()` starts a render. Effects run only when the test calls
 * `commit()` (the ones whose dependencies changed, cleanup first), and `unmount()` runs every cleanup. `useCallback` keeps the
 * first closure and `useMemo` the first value per dependency list, which is what a hook with stable dependencies does.
 */
export const REACT_STUB = `
  let slots = [], cursor = 0;
  export const effects = [];
  export const begin = () => { cursor = 0; effects.length = 0; };
  export const reset = () => { slots = []; cursor = 0; effects.length = 0; };
  const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  export function useRef(initial) { const i = cursor++; slots[i] ??= { current: initial }; return slots[i]; }
  export function useMemo(make, deps) {
    const i = cursor++;
    if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: make(), deps };
    return slots[i].value;
  }
  export function useCallback(callback) { const i = cursor++; slots[i] ??= callback; return slots[i]; }
  export function useState(initial) {
    const i = cursor++;
    if (!slots[i]) {
      const slot = { value: typeof initial === "function" ? initial() : initial };
      slot.set = (next) => { slot.value = typeof next === "function" ? next(slot.value) : next; };
      slots[i] = slot;
    }
    return [slots[i].value, slots[i].set];
  }
  export function useEffect(effect, deps) {
    const i = cursor++;
    slots[i] ??= { prev: undefined, cleanup: undefined, ran: false };
    effects.push({ slot: slots[i], effect, deps });
  }
  export function commit() {
    for (const { slot, effect, deps } of effects.splice(0)) {
      if (slot.ran && deps && same(slot.prev, deps)) continue;
      if (typeof slot.cleanup === "function") slot.cleanup();
      slot.ran = true; slot.prev = deps;
      slot.cleanup = effect();
    }
  }
  export function unmount() { for (const slot of slots) if (slot && typeof slot.cleanup === "function") { slot.cleanup(); slot.cleanup = undefined; } }
  export function useReducer(reducer, initial, init) {
    const i = cursor++;
    if (!slots[i]) {
      const slot = { state: init ? init(initial) : initial };
      slot.dispatch = (action) => { slot.state = reducer(slot.state, action); };
      slots[i] = slot;
    }
    return [slots[i].state, slots[i].dispatch];
  }
  export function createContext(value) { return { Provider: null, value }; }
  export function useContext(context) { return context.value; }
`;

/** Serves REACT_STUB as `react` to the given source files (matched by the end of the importing path). */
export function reactStub(importers: readonly string[]): Plugin {
  return { name: "retouch-hooks-stub", setup(build) {
    build.onResolve({ filter: /^react$/ }, (args) => (importers.some((name) => args.importer.endsWith(name))
      ? { path: "react", namespace: "hooks-stub" } : undefined));
    // The test's own entry reads begin/reset/commit/effects through this name.
    build.onResolve({ filter: /^hooks-stub-control$/ }, () => ({ path: "react", namespace: "hooks-stub" }));
    build.onLoad({ filter: /.*/, namespace: "hooks-stub" }, () => ({ loader: "js", contents: REACT_STUB }));
  } };
}
