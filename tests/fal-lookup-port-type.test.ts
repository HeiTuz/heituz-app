import assert from "node:assert/strict";
import { test } from "node:test";
import type { FalLookupPort, FalQueuePort } from "../lib/fal/types.ts";
import type { FalLookupInput } from "../lib/fal/lookup.ts";

/**
 * A look-up cannot submit: the type it is given has no `submit` (and no `cancel`). These lines are checked by `npm run typecheck:tests`;
 * if `FalLookupPort` ever grows a way to send a request, one of them stops compiling.
 */

type Has<T, K extends string> = K extends keyof T ? true : false;
type Expect<T extends true> = T;

export type LookupPortHasNoSubmit = Expect<Has<FalLookupPort, "submit"> extends false ? true : false>;
export type LookupPortHasNoCancel = Expect<Has<FalLookupPort, "cancel"> extends false ? true : false>;
export type LookupPortReads = Expect<Has<FalLookupPort, "status" | "result" | "download">>;
export type DriverTakesTheSmallPort = Expect<FalLookupInput["port"] extends FalLookupPort ? true : false>;
export type FullPortFitsTheSmallOne = Expect<FalQueuePort extends FalLookupPort ? true : false>;

test("the look-up port type is checked at compile time (typecheck:tests); at run time the full port still has what the small one lacks", () => {
  const keys: Array<keyof FalQueuePort> = ["submit", "status", "result", "cancel", "download"];
  assert.equal(keys.length, 5);
});
