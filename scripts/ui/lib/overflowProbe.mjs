/* global document, getComputedStyle -- page.evaluate 콜백은 브라우저 안에서 돈다 */
// 잘림 탐침(rem 설계 4.1). 화소를 바꾸지 않고 읽기만 한다.
//  (a) 글이 있고 overflow 가 hidden·clip 이거나 text-overflow: ellipsis 인 요소 가운데 내용이 상자보다 큰 것
//  (b) 문서 가로 넘침
// 항목끼리는 상자 좌표가 아니라 (장 이름, 선택자 경로, 글 앞 20자, 종류)로 맞춘다. 상자는 루트 글자 크기마다 달라진다.

/** page.evaluate 로 돌린다. 결과는 { clipped: [{ path, text, kind, box }], docOverflow: null | { scrollWidth, clientWidth } }. */
export function probeOverflow(page) {
  return page.evaluate(() => {
    const path = (el) => {
      const parts = [];
      for (let node = el; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) {
        const cls = [...node.classList].slice(0, 2).map((c) => `.${c}`).join("");
        parts.unshift(`${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}${cls}`);
        if (node.id) break;
      }
      return parts.join(">");
    };
    const clipped = [];
    for (const el of document.querySelectorAll("body *")) {
      const text = (el.textContent ?? "").trim();
      if (!text) continue;
      const style = getComputedStyle(el);
      const clips = ["hidden", "clip"].some((v) => style.overflowX === v || style.overflowY === v) || style.textOverflow === "ellipsis";
      if (!clips) continue;
      const x = el.scrollWidth > el.clientWidth + 1;
      const y = el.scrollHeight > el.clientHeight + 1;
      if (!x && !y) continue;
      const r = el.getBoundingClientRect();
      clipped.push({ path: path(el), text: text.slice(0, 20), kind: x && y ? "xy" : x ? "x" : "y", box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] });
    }
    const root = document.documentElement;
    return { clipped, docOverflow: root.scrollWidth > root.clientWidth + 1 ? { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth } : null };
  });
}
