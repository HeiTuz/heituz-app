// Preloaded by scripts/isolated.sh (NODE_OPTIONS=--import). Refuses any TCP connection that is
// not loopback so a test can never reach a real provider or login service. It changes no
// environment variable, so code that inspects proxy/auth variables behaves exactly as in use.
import dns from "node:dns";
import net from "node:net";

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3})$/i;

function target(args) {
  const [first, second] = args;
  if (first && typeof first === "object" && !Array.isArray(first)) {
    if (first.path) return null; // unix socket / named pipe
    return String(first.host ?? "localhost");
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return null; // unix socket path
  return typeof second === "string" ? second : "localhost";
}

// The installed HeiTuz app serves on 47333. A test that reaches it logs the user out or starts a login
// (2026-10-16 incident), so no test process may connect there, loopback or not.
const USER_APP_PORT = 47333;

function targetPort(args) {
  const [first] = args;
  if (first && typeof first === "object" && !Array.isArray(first)) return first.path ? null : Number(first.port);
  return typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first)) ? Number(first) : null;
}

const originalConnect = net.Socket.prototype.connect;

const realLookup = dns.lookup;

/**
 * A caller that supplies its own `lookup`, or a test that replaced `dns.lookup` in this
 * process (a pinned or controlled resolver, as the download tests do for names under
 * `.invalid`), is judged by the address that resolver returns, not by the name it was given.
 * A name that would go to the real resolver is refused by name, before any DNS query.
 */
function guardLookup(lookup) {
  return function guardedLookup(hostname, options, callback) {
    const done = typeof options === "function" ? options : callback;
    const opts = typeof options === "function" ? {} : options;
    return lookup.call(this, hostname, opts, (error, address, family) => {
      const addresses = Array.isArray(address) ? address.map((entry) => entry?.address) : [address];
      const outside = error ? undefined : addresses.find((entry) => typeof entry === "string" && !LOOPBACK.test(entry));
      if (outside !== undefined) {
        done(Object.assign(new Error(`external network blocked in isolated run: ${outside} (resolved from ${hostname})`), { code: "ECONNREFUSED" }));
        return;
      }
      done(error, address, family);
    });
  };
}

net.Socket.prototype.connect = function connect(...args) {
  // net.connect hands over an already normalized [options, callback] array; keep it (its marker) and edit in place.
  const normalized = Array.isArray(args[0]) ? args[0] : args;
  const host = target(normalized);
  if (targetPort(normalized) === USER_APP_PORT) {
    const error = Object.assign(new Error(`connection to the installed app port ${USER_APP_PORT} blocked in isolated run`), { code: "ECONNREFUSED" });
    process.nextTick(() => this.destroy(error));
    return this;
  }
  if (host !== null && !LOOPBACK.test(host.replace(/^\[|\]$/g, ""))) {
    const options = normalized[0];
    const lookup = options && typeof options === "object"
      ? (typeof options.lookup === "function" ? options.lookup : dns.lookup !== realLookup ? dns.lookup : null)
      : null;
    if (lookup) {
      normalized[0] = { ...options, lookup: guardLookup(lookup) };
    } else {
      const error = Object.assign(new Error(`external network blocked in isolated run: ${host}`), { code: "ECONNREFUSED" });
      process.nextTick(() => this.destroy(error));
      return this;
    }
  }
  return originalConnect.apply(this, args);
};
