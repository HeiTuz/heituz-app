// M3 시뮬레이터 시험에서만 잠시 계측한다. 주소나 사진은 기록하지 않는다.
let sample: { fetch: number; xhr: number; trialCloud: number } | undefined;
let editorFetch: { loopback: number; other: number; feed: number } | undefined;

export function recordFeedRequest() {
  if (editorFetch) editorFetch.feed++;
}

export function recordTrialMake() {
  if (sample) sample.trialCloud += 1;
}

export function observeCaptureTraffic(section: "Capture" | "Editor" = "Capture") {
  if (process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT !== "1") return;
  const counts = { fetch: 0, xhr: 0, trialCloud: 0 };
  const previousFetch = globalThis.fetch;
  const previousSend = XMLHttpRequest.prototype.send;
  sample = counts;
  editorFetch = section === "Editor" ? { loopback: 0, other: 0, feed: 0 } : undefined;
  globalThis.fetch = (...args) => {
    counts.fetch += 1;
    if (editorFetch) {
      const request = args[0];
      const address = typeof request === "string" ? request : "url" in request ? request.url : String(request);
      if (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(address)) editorFetch.loopback++;
      else editorFetch.other++;
    }
    return previousFetch(...args);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    counts.xhr += 1;
    return previousSend.apply(this, args);
  };
  return () => {
    globalThis.fetch = previousFetch;
    XMLHttpRequest.prototype.send = previousSend;
    sample = undefined;
    console.info(`HeiTuz${section}Audit`, JSON.stringify({ ...counts, ...editorFetch }));
    editorFetch = undefined;
  };
}
