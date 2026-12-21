import { test } from "node:test";
import assert from "node:assert/strict";
import { markdown } from "../prototype/markdown.mjs";

test("Renders common Markdown blocks and emphasis", () => {
  assert.equal(
    markdown("Intro **bold** and *italic*.\nContinues here.\n\n- first\n- `code`\n\n1. one\n2. two"),
    '<div class="markdown"><p>Intro <strong>bold</strong> and <em>italic</em>. Continues here.</p><ul><li>first</li><li><code>code</code></li></ul><ol><li>one</li><li>two</li></ol></div>',
  );
});

test("Treats HTML and unsafe link syntax as plain text", () => {
  const html = markdown('<img src=x onerror="alert(1)">\n\n<strong>literal</strong>');
  assert.equal(
    html,
    '<div class="markdown"><p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p><p>&lt;strong&gt;literal&lt;/strong&gt;</p></div>',
  );
});
