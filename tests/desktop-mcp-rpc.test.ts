import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLineReader } from "../desktop/mcp-proxy/rpc.mjs";

describe("MCP line reader", () => {
  it("drops an oversize line and a bad JSON line, keeps reading, across chunk splits", () => {
    const messages: unknown[] = [];
    const errors: string[] = [];
    const read = createLineReader((m: unknown) => messages.push(m), (e: Error) => errors.push(e.message), 16);
    read(Buffer.from('{"a":1}\n' + "x".repeat(20)));
    read(Buffer.from("x".repeat(20)));
    read(Buffer.from('xxx\n{"b":2}\nnot json\n{"c":3}\n'));
    read(Buffer.from('{"d":'));
    read(Buffer.from("4}\n"));
    assert.deepEqual(messages, [{ a: 1 }, { b: 2 }, { c: 3 }, { d: 4 }]);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /exceeded/);
  });

  it("keeps a 3-byte Hangul character split across chunks intact", () => {
    const messages: unknown[] = [];
    const read = createLineReader((m: unknown) => messages.push(m), undefined);
    const bytes = Buffer.from('{"t":"한글"}\n');
    const cut = bytes.indexOf(Buffer.from("한")) + 1;
    read(bytes.subarray(0, cut));
    read(bytes.subarray(cut, cut + 3));
    read(bytes.subarray(cut + 3));
    assert.deepEqual(messages, [{ t: "한글" }]);
  });
});
