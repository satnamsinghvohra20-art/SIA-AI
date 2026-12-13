(() => {
  const CODE_FILE_EXTENSIONS = Object.freeze({
    bash: "sh", c: "c", cpp: "cpp", cs: "cs", css: "css", dockerfile: "txt", go: "go",
    html: "html", ini: "ini", java: "java", javascript: "js", js: "js", json: "json",
    jsx: "jsx", kotlin: "kt", markdown: "md", md: "md", php: "php", powershell: "ps1",
    ps1: "ps1", py: "py", python: "py", ruby: "rb", rs: "rs", rust: "rs", sh: "sh",
    shell: "sh", sql: "sql", swift: "swift", text: "txt", toml: "toml", ts: "ts",
    typescript: "ts", tsx: "tsx", txt: "txt", xml: "xml", yaml: "yaml", yml: "yml",
  });

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function formatInlineMarkdown(safeText) {
    return safeText
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1 ↗</a>')
      .replace(/\n/g, "<br/>");
  }

  function formatMarkdown(text) {
    if (!text) return "";
    const safeText = escapeHtml(text);
    const codeBlockPattern = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    let output = "";
    let lastIndex = 0;
    let match;

    while ((match = codeBlockPattern.exec(safeText))) {
      output += formatInlineMarkdown(safeText.slice(lastIndex, match.index));
      const language = match[1].trim() || "code";
      output += `<div class="code-block-wrapper">
        <div class="code-block-header">
          <span class="code-lang-tag">${language}</span>
          <div class="code-block-actions">
            <button class="copy-code-btn" type="button" aria-label="Copy code">Copy</button>
            <button class="download-code-btn" type="button" data-extension="${Object.prototype.hasOwnProperty.call(CODE_FILE_EXTENSIONS, language.toLowerCase()) ? CODE_FILE_EXTENSIONS[language.toLowerCase()] : "txt"}" aria-label="Download code as a file">Download</button>
          </div>
        </div>
        <pre><code>${match[2].trim()}</code></pre>
      </div>`;
      lastIndex = codeBlockPattern.lastIndex;
    }

    output += formatInlineMarkdown(safeText.slice(lastIndex));
    return output;
  }

  const api = { escapeHtml, formatMarkdown };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") Object.assign(window, api);
})();
