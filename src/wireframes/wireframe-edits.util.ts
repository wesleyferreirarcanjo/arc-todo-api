import { createHash } from "crypto";
import { assertWireframeHtml } from "./default-wireframe-html";

export const WIREFRAME_SLICE_MAX_CHARS = 4096;
const SLICE_DEFAULT_CHARS = 1200;

export interface WireframeEdit {
  before: string;
  after: string;
}

export class WireframeEditError extends Error {}

export function wireframeRevision(html: string): string {
  return createHash("sha256").update(html, "utf8").digest("hex");
}

/** Screens are `<section id="page-*">`; reusable blocks carry `data-block="name"`. */
export function wireframeOutline(html: string) {
  const names = (pattern: RegExp) => [
    ...new Set(Array.from(html.matchAll(pattern), (m) => m[2])),
  ];
  return {
    screens: names(/<section\b[^>]*?\sid\s*=\s*(["'])(page-[^"']+)\1/gi),
    blocks: names(/<[a-z][^<>]*?\sdata-block\s*=\s*(["'])([^"'<>]+)\1/gi),
  };
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * Bounded literal excerpt. With `q`, `start` is where the search begins and
 * `next` points at a further match; without it, `next` is the following chunk.
 * Offsets are UTF-16 code units.
 */
export function wireframeSlice(
  html: string,
  {
    q,
    start = 0,
    limit = SLICE_DEFAULT_CHARS,
  }: { q?: string; start?: number; limit?: number },
): { offset: number | null; excerpt: string; next: number | null } {
  const size = Math.min(
    Math.max(limit, q?.length ?? 0, 2),
    WIREFRAME_SLICE_MAX_CHARS,
  );
  let from = start;
  let match = -1;
  if (q) {
    match = html.indexOf(q, start);
    if (match < 0) return { offset: null, excerpt: "", next: null };
    from = Math.max(0, match - Math.floor(Math.max(0, size - q.length) / 2));
  }
  if (isLowSurrogate(html.charCodeAt(from))) from -= 1;
  let end = Math.min(html.length, from + size);
  if (end < html.length && isHighSurrogate(html.charCodeAt(end - 1))) end -= 1;

  let next: number | null = end < html.length ? end : null;
  if (q) {
    const following = html.indexOf(q, match + q.length);
    next = following < 0 ? null : match + q.length;
  }
  return { offset: from, excerpt: html.slice(from, end), next };
}

/** All edits are located in the same original; any failure throws before splicing. */
export function applyWireframeEdits(
  html: string,
  edits: WireframeEdit[],
): string {
  const located = edits.map(({ before, after }, index) => {
    const label = `Edit ${index + 1}`;
    if (!before) throw new WireframeEditError(`${label}: before is empty.`);
    const at = html.indexOf(before);
    if (at < 0) throw new WireframeEditError(`${label}: before was not found.`);
    if (html.indexOf(before, at + 1) >= 0) {
      throw new WireframeEditError(
        `${label}: before matches more than once. Add surrounding text.`,
      );
    }
    return { at, end: at + before.length, after };
  });
  located.sort((a, b) => a.at - b.at);
  if (located.some((edit, i) => i > 0 && edit.at < located[i - 1].end)) {
    throw new WireframeEditError("Edits overlap. Merge them into one edit.");
  }
  let out = html;
  for (let i = located.length - 1; i >= 0; i -= 1) {
    const { at, end, after } = located[i];
    out = out.slice(0, at) + after + out.slice(end);
  }
  try {
    return assertWireframeHtml(out);
  } catch (err) {
    throw new WireframeEditError((err as Error).message);
  }
}

if (require.main === module) {
  const assert: typeof import("assert") = require("assert");
  const html =
    '<!DOCTYPE html>\r\n<section id="page-home"><button data-block="cta">Save 😀 $&</button>\r\n' +
    '<button data-block="cta">Other</button></section>';

  const out = applyWireframeEdits(html, [
    { before: "Save 😀 $&", after: "Publish now $1 $$" },
    { before: "Other", after: "X" },
  ]);
  assert.strictEqual(
    out,
    html.replace("Save 😀 $&", () => "Publish now $1 $$").replace("Other", "X"),
  );
  assert.ok(out.includes("\r\n"));

  const rejects = (edits: WireframeEdit[]) =>
    assert.throws(() => applyWireframeEdits(html, edits), WireframeEditError);
  rejects([{ before: 'data-block="cta"', after: "x" }]); // repeated
  rejects([{ before: "missing", after: "x" }]);
  rejects([{ before: "", after: "x" }]);
  rejects([
    { before: "Save 😀", after: "a" },
    { before: "😀 $&", after: "b" },
  ]); // overlap
  rejects([{ before: "<!DOCTYPE html>", after: "" }]); // invalid document
  rejects([{ before: "Other", after: "x".repeat(200_000) }]); // oversize

  assert.deepStrictEqual(wireframeOutline(html), {
    screens: ["page-home"],
    blocks: ["cta"],
  });

  const hit = wireframeSlice(html, { q: "data-block", limit: 20 });
  assert.ok(hit.excerpt.includes("data-block") && hit.excerpt.length <= 20);
  assert.ok(hit.next !== null);
  assert.strictEqual(
    wireframeSlice(html, { q: "data-block", start: hit.next! }).next,
    null,
  );
  assert.strictEqual(wireframeSlice(html, { q: "absent" }).offset, null);

  const emoji = html.indexOf("😀");
  assert.strictEqual(
    wireframeSlice(html, { start: emoji + 1, limit: 4 }).offset,
    emoji,
  );
  assert.ok(
    !wireframeSlice(html, { start: emoji - 3, limit: 4 }).excerpt.endsWith(
      "\ud83d",
    ),
  );

  let rebuilt = "";
  for (let at: number | null = 0; at !== null;) {
    const page = wireframeSlice(html, { start: at, limit: 7 });
    rebuilt += page.excerpt;
    at = page.next;
  }
  assert.strictEqual(rebuilt, html);
  assert.strictEqual(
    wireframeSlice("a".repeat(9000), { limit: 99999 }).excerpt.length,
    4096,
  );
  console.log("wireframe-edits self-check passed");
}
