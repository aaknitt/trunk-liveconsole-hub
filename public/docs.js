/**
 * Tiny Markdown → HTML for docs/connecting.md (headings, lists, tables, code, links).
 * Keep in sync with the subset we use in docs/*.md — not a full CommonMark parser.
 */

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineFormat(text) {
  let s = escapeHtml(text);
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
  return s;
}

function isTableSep(line) {
  return /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(line);
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  let para = [];

  const flushPara = () => {
    if (!para.length) return;
    out.push(`<p>${inlineFormat(para.join(" "))}</p>`);
    para = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("```")) {
      flushPara();
      const lang = escapeHtml(line.slice(3).trim());
      i++;
      const buf = [];
      while (i < lines.length && !lines[i].startsWith("```")) {
        buf.push(lines[i]);
        i++;
      }
      i++; // closing fence
      out.push(`<pre><code class="language-${lang}">${escapeHtml(buf.join("\n"))}</code></pre>`);
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flushPara();
      const header = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      let html = "<table><thead><tr>";
      for (const h of header) html += `<th>${inlineFormat(h)}</th>`;
      html += "</tr></thead><tbody>";
      for (const row of rows) {
        html += "<tr>";
        for (let c = 0; c < header.length; c++) html += `<td>${inlineFormat(row[c] ?? "")}</td>`;
        html += "</tr>";
      }
      html += "</tbody></table>";
      out.push(html);
      continue;
    }

    if (line.trim() === "") {
      flushPara();
      i++;
      continue;
    }

    if (line.trim() === "---") {
      flushPara();
      out.push("<hr />");
      i++;
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flushPara();
      const level = heading[1].length;
      out.push(`<h${level}>${inlineFormat(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    const check = /^- \[([ xX])\]\s+(.+)$/.exec(line);
    if (check) {
      flushPara();
      out.push("<ul>");
      while (i < lines.length) {
        const m = /^- \[([ xX])\]\s+(.+)$/.exec(lines[i]);
        if (!m) break;
        const done = m[1] !== " ";
        out.push(`<li>${done ? "☑" : "☐"} ${inlineFormat(m[2])}</li>`);
        i++;
      }
      out.push("</ul>");
      continue;
    }

    const ul = /^[-*]\s+(.+)$/.exec(line);
    if (ul) {
      flushPara();
      out.push("<ul>");
      while (i < lines.length) {
        if (/^- \[[ xX]\]\s+/.test(lines[i])) break;
        const m = /^[-*]\s+(.+)$/.exec(lines[i]);
        if (!m) break;
        out.push(`<li>${inlineFormat(m[1])}</li>`);
        i++;
      }
      out.push("</ul>");
      continue;
    }

    const ol = /^\d+\.\s+(.+)$/.exec(line);
    if (ol) {
      flushPara();
      out.push("<ol>");
      while (i < lines.length) {
        const m = /^\d+\.\s+(.+)$/.exec(lines[i]);
        if (!m) break;
        out.push(`<li>${inlineFormat(m[1])}</li>`);
        i++;
      }
      out.push("</ol>");
      continue;
    }

    para.push(line.trim());
    i++;
  }
  flushPara();
  return out.join("\n");
}

const el = document.getElementById("doc");
try {
  const r = await fetch("/docs/connecting.md", { cache: "no-store" });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  const md = await r.text();
  el.innerHTML = renderMarkdown(md);
  document.title = "Connecting TRP — Live Console Hub";
} catch (err) {
  el.innerHTML = `<p class="err">Could not load setup guide: ${escapeHtml(err.message || String(err))}</p>`;
}
