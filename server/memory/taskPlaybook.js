const defaults = require("./taskPlaybook.json");
const SECTIONS = ["to_do", "to_ask", "never_do"];
const HEADER = "[SIA TASK PLAYBOOK — standing user preferences subject to safety rules and required approvals]";

function readDefaultTaskPlaybook() {
  return Object.fromEntries(SECTIONS.map((section) => [
    section,
    Array.isArray(defaults[section])
      ? [...new Set(defaults[section].filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()))]
      : [],
  ]));
}

function mergeTaskPlaybook(saved) {
  const base = readDefaultTaskPlaybook();
  return Object.fromEntries(SECTIONS.map((section) => {
    const existing = Array.isArray(saved?.[section])
      ? saved[section].filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim())
      : [];
    return [section, [...new Set([...existing, ...base[section]])]];
  }));
}

function formatTaskPlaybook(playbook) {
  const merged = mergeTaskPlaybook(playbook);
  const titles = { to_do: "To do", to_ask: "To ask", never_do: "Never do" };
  return SECTIONS.map((section) => `${titles[section]}:\n${merged[section].map((item) => `- ${item}`).join("\n")}`).join("\n\n");
}

function playbookMessage(playbook) {
  return { role: "system", content: `${HEADER}\n${formatTaskPlaybook(playbook)}` };
}

function isPlaybookMessage(entry) {
  return entry?.role === "system" && typeof entry.content === "string" && entry.content.startsWith(HEADER + "\n");
}

module.exports = { readDefaultTaskPlaybook, mergeTaskPlaybook, formatTaskPlaybook, playbookMessage, isPlaybookMessage };
