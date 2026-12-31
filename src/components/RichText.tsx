import React from "react";

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) {
      nodes.push(<b key={`${keyPrefix}-${i++}`}>{tok.slice(2, -2)}</b>);
    } else {
      nodes.push(
        <code className="ic-inline" key={`${keyPrefix}-${i++}`}>
          {tok.slice(1, -1)}
        </code>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function RichText({ text, className }: { text: string; className?: string }) {
  const clean = (text ?? "").replace(/\r\n/g, "\n");
  const lines = clean.split("\n");
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];
  const flushList = (key: string) => {
    if (listItems.length) {
      blocks.push(
        <ul className="rt-list" key={`ul-${key}`}>
          {listItems.map((li, idx) => (
            <li key={idx}>{renderInline(li, `l-${key}-${idx}`)}</li>
          ))}
        </ul>,
      );
      listItems = [];
    }
  };
  lines.forEach((raw, idx) => {
    const line = raw.replace(/\s+$/, "");
    const trimmed = line.trim();
    if (!trimmed) {
      flushList(String(idx));
      return;
    }
    const listMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (listMatch) {
      listItems.push(listMatch[1]);
      return;
    }
    flushList(String(idx));
    const heading = trimmed.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      blocks.push(
        <p className="rt-heading" key={`p-${idx}`}>
          {renderInline(heading[1], `h-${idx}`)}
        </p>,
      );
    } else {
      blocks.push(
        <p className="rt-p" key={`p-${idx}`}>
          {renderInline(trimmed, `t-${idx}`)}
        </p>,
      );
    }
  });
  flushList("end");
  return <div className={`rich ${className ?? ""}`}>{blocks}</div>;
}

export function inlineText(text: string): string {
  return (text ?? "").replace(/`/g, "").replace(/\*\*/g, "");
}
