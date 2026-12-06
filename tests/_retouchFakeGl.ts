// A stand-in WebGL2 context for tests that count what the retouch renderer asks of the GPU. It draws nothing: every call is
// recorded, constants are made up (NO_ERROR is 0, the framebuffer always reports complete), every create* call returns an object
// and getUniformLocation returns { uniform: <name> } so a test can tell which uniform a call set.

export interface FakeGlCall {
  name: string;
  args: unknown[];
}

export interface FakeGl {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement;
  calls: FakeGlCall[];
  /** The calls to one function, in order. */
  callsOf(name: string): unknown[][];
  /** The values given to one uniform through uniform1i, in order. */
  uniformValues(uniform: string): unknown[];
}

export function createFakeGl(): FakeGl {
  const calls: FakeGlCall[] = [];
  const constants = new Map<string, number>([["NO_ERROR", 0]]);
  const constant = (name: string): number => {
    let value = constants.get(name);
    if (value === undefined) {
      value = 1000 + constants.size;
      constants.set(name, value);
    }
    return value;
  };
  const handler: ProxyHandler<object> = {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      if (/^[A-Z][A-Z0-9_]*$/.test(property)) return constant(property);
      return (...args: unknown[]) => {
        calls.push({ name: property, args });
        if (property.startsWith("create")) return {};
        switch (property) {
          case "getUniformLocation":
            return { uniform: args[1] };
          case "getExtension":
            return {};
          case "getShaderParameter":
          case "getProgramParameter":
            return true;
          case "getParameter":
            return args[0] === constant("MAX_VIEWPORT_DIMS") ? new Int32Array([4096, 4096]) : 4096;
          case "getError":
            return 0;
          case "checkFramebufferStatus":
            return constant("FRAMEBUFFER_COMPLETE");
          case "isContextLost":
            return false;
          case "getShaderInfoLog":
          case "getProgramInfoLog":
            return "";
          default:
            return undefined;
        }
      };
    },
  };
  const gl = new Proxy({}, handler) as unknown as WebGL2RenderingContext;
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => gl,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;
  const callsOf = (name: string) => calls.filter((call) => call.name === name).map((call) => call.args);
  const uniformValues = (uniform: string) => callsOf("uniform1i").filter((args) => (args[0] as { uniform?: string } | undefined)?.uniform === uniform).map((args) => args[1]);
  return { gl, canvas, calls, callsOf, uniformValues };
}
