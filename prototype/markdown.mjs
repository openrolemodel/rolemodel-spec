const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );

function inline(value) {
  let text = escape(value);
  text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  return text;
}

export function markdown(source) {
  const lines = String(source ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const blocks = [];
  let paragraph = [];
  let list = null;
  const flushParagraph = () => {
    if (paragraph.length) blocks.push("<p>" + inline(paragraph.join(" ")) + "</p>");
    paragraph = [];
  };
  const flushList = () => {
    if (list)
      blocks.push(
        "<" +
          list.tag +
          ">" +
          list.items.map((line) => "<li>" + inline(line) + "</li>").join("") +
          "</" +
          list.tag +
          ">",
      );
    list = null;
  };
  for (const line of lines) {
    const bullet = /^\s*[-+*]\s+(.+)$/.exec(line);
    const number = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (bullet || number) {
      flushParagraph();
      const tag = bullet ? "ul" : "ol";
      if (list?.tag !== tag) flushList();
      list ??= { tag, items: [] };
      list.items.push((bullet ?? number)[1]);
    } else if (/^\s{0,3}#{1,6}\s+/.test(line)) {
      flushParagraph();
      flushList();
      const match = /^\s{0,3}(#{1,6})\s+(.+)$/.exec(line);
      const tag = "h" + match[1].length;
      blocks.push("<" + tag + ">" + inline(match[2]) + "</" + tag + ">");
    } else if (!line.trim()) {
      flushParagraph();
      flushList();
    } else {
      flushList();
      paragraph.push(line.trim());
    }
  }
  flushParagraph();
  flushList();
  return '<div class="markdown">' + blocks.join("") + "</div>";
}
