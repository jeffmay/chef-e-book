import { describe, expect, it } from "vitest";
import { escapeHtml, html, raw } from "../html.ts";

describe("html", () => {
  it("escapes every interpolated string", () => {
    const name = "<script>alert(\"x\")</script> & 'friends'";

    expect(html`<p title="${name}">${name}</p>`.text).toBe(
      '<p title="&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;friends&#39;">' +
        "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;friends&#39;</p>",
    );
  });

  it("nests built markup without escaping it again, and joins arrays", () => {
    const items = ["a<b", "c"].map((item) => html`<li>${item}</li>`);
    // prettier-ignore
    const list = html`<ul>${items}</ul>`;

    expect(list.text).toBe("<ul><li>a&lt;b</li><li>c</li></ul>");
  });

  it("renders nothing for absent values and booleans", () => {
    expect(html`[${undefined}${null}${false}${true}]`.text).toBe("[]");
  });

  it("keeps trusted markup marked raw", () => {
    expect(html`${raw("<svg></svg>")}`.text).toBe("<svg></svg>");
    expect(escapeHtml("<svg>")).toBe("&lt;svg&gt;");
  });
});
