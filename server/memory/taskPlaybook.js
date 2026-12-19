const fs = require("fs");
const path = require("path");

const PLAYBOOK_PATH = path.join(__dirname, "taskPlaybook.json");
const SECTIONS = ["to_do", "to_ask", "never_do"];

function readDefaultTaskPlaybook() {
  const parsed = JSON.parse(fs.readFileSync(PLAYBOOK_PATH, "utf8"));
  return Object.fromEntries(SECTIONS.map((section) => [
    section,
    Array.isArray(parsed[section])
      ? [...new Set(parsed[section].filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()))]
      : [],
  ]));
}

function mergeTaskPlaybook(saved) {
  const defaults = readDefaultTaskPlaybook();
  return Object.fromEntries(SECTIONS.map((section) => {
    const existing = Array.isArray(saved?.[section])
      ? saved[section].filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim())
      : [];
    return [section, [...new Set([...existing, ...defaults[section]])]];
  }));
}

function formatTaskPlaybook(playbook) {
  const merged = mergeTaskPlaybook(playbook);
  const titles = { to_do: "To do", to_ask: "To ask", never_do: "Never do" };
  return SECTIONS.map((section) => `${titles[section]}:\n${merged[section].map((item) => `- ${item}`).join("\n")}`).join("\n\n");
}

module.exports = { readDefaultTaskPlaybook, mergeTaskPlaybook, formatTaskPlaybook };
