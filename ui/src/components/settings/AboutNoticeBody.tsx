import { splitNoticeBlocks, tokenizeNoticeLinks } from "../../lib/aboutNoticeBlocks";

/** One notice section: prose with clickable URLs, licence text in a fixed-width block, no fence marker lines. */
export function AboutNoticeBody({ body }: { body: string }) {
  return (
    <div className="about-notices__body">
      {splitNoticeBlocks(body).map((block, i) => block.kind === "fence" ? (
        <pre key={i} className="about-notices__licence">{block.text}</pre>
      ) : (
        <p key={i} className="about-notices__prose">
          {tokenizeNoticeLinks(block.text).map((token, j) => token.kind === "link" ? (
            <a key={j} href={token.text} target="_blank" rel="noopener noreferrer">{token.text}</a>
          ) : token.text)}
        </p>
      ))}
    </div>
  );
}
