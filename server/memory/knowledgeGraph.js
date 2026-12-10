const fs = require("fs");
const path = require("path");
const { callOpenRouter, isFreeTierAccount } = require("../openrouterClient");
const { getModelForCategory } = require("../modelRegistry");
const { resolveDataDirectory } = require("../dataDirectory");
const { trackFile } = require("../memoryPersistence");

const DATA_DIR = resolveDataDirectory();
const GLOBAL_KNOWLEDGE_PATH = path.join(DATA_DIR, "knowledge.json");
const SESSIONS_DIR = path.join(DATA_DIR, "sessions");
const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const MIGRATED_CONVERSATION_MEMORY = new Set();

function assertValidSessionId(sessionId) {
  if (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error(`Invalid sessionId: ${JSON.stringify(sessionId)}`);
  }
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function sessionKnowledgePath(sessionId) {
  assertValidSessionId(sessionId);
  const dir = path.join(SESSIONS_DIR, sessionId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "knowledge.json");
}

function defaultKnowledge() {
  return {
    user: {
      name: "Sir",
      preferences: {},
      interests: [],
    },
    contacts: {},
    projects: {},
    facts: [],
    verified_fixes: [],
    last_updated: new Date().toISOString(),
  };
}

function knowledgePath(sessionId) {
  return sessionId ? sessionKnowledgePath(sessionId) : GLOBAL_KNOWLEDGE_PATH;
}

function readKnowledgeFile(targetPath) {
  if (!fs.existsSync(targetPath)) return { knowledge: defaultKnowledge(), exists: false };
  try {
    return { knowledge: JSON.parse(fs.readFileSync(targetPath, "utf-8")), exists: true };
  } catch (error) {
    console.error(`[KnowledgeGraph] Read error from ${targetPath}:`, error.message);
    throw new Error("SIA could not read its saved long-term memory. The saved file was left untouched.");
  }
}

function mergeKnowledge(target, source) {
  let changed = false;
  target.user ||= { name: "Sir", preferences: {}, interests: [] };
  target.user.preferences ||= {};
  target.user.interests ||= [];
  target.contacts ||= {};
  target.projects ||= {};
  target.facts = Array.isArray(target.facts) ? target.facts : [];
  target.verified_fixes = Array.isArray(target.verified_fixes) ? target.verified_fixes : [];
  if ((!target.user.name || target.user.name === "Sir") && source.user?.name && source.user.name !== "Sir") {
    target.user.name = source.user.name;
    changed = true;
  }
  for (const [key, value] of Object.entries(source.user?.preferences || {})) {
    if (target.user.preferences[key] === undefined) {
      target.user.preferences[key] = value;
      changed = true;
    }
  }
  const interestsBefore = target.user.interests.length;
  target.user.interests = [...new Set([...target.user.interests, ...(source.user?.interests || [])])];
  changed ||= target.user.interests.length !== interestsBefore;

  for (const section of ["contacts", "projects"]) {
    for (const [key, value] of Object.entries(source[section] || {})) {
      if (target[section][key] === undefined) {
        target[section][key] = value;
        changed = true;
      }
    }
  }
  const knownFacts = new Set(target.facts.map((fact) => String(fact?.text || "").toLowerCase().trim()));
  for (const fact of source.facts || []) {
    const key = String(fact?.text || "").toLowerCase().trim();
    if (key && !knownFacts.has(key)) {
      target.facts.push(fact);
      knownFacts.add(key);
      changed = true;
    }
  }
  const fixesByIssue = new Map(target.verified_fixes.map((fix) => [String(fix?.issue || "").toLowerCase().trim(), fix]));
  for (const fix of source.verified_fixes || []) {
    const key = String(fix?.issue || "").toLowerCase().trim();
    const existing = fixesByIssue.get(key);
    const sourceTime = String(fix.updated_at || fix.created_at || "");
    const existingTime = String(existing?.updated_at || existing?.created_at || "");
    if (key && (!existing || sourceTime > existingTime)) {
      fixesByIssue.set(key, fix);
      changed = true;
    }
  }
  if (changed) target.verified_fixes = [...fixesByIssue.values()];
  return changed;
}

function migrateConversationKnowledge(sessionId) {
  if (!sessionId || MIGRATED_CONVERSATION_MEMORY.has(sessionId)) return;
  ensureDataDir();
  const prefix = `${sessionId}_`;
  const ownerPath = sessionKnowledgePath(sessionId);
  const ownerFile = readKnowledgeFile(ownerPath);
  const legacy = [];

  if (fs.existsSync(SESSIONS_DIR)) {
    for (const entry of fs.readdirSync(SESSIONS_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
      if (!/^[a-f0-9]{32}$/i.test(entry.name.slice(prefix.length))) continue;
      const parsed = readKnowledgeFile(path.join(SESSIONS_DIR, entry.name, "knowledge.json"));
      if (parsed.exists) legacy.push(parsed.knowledge);
    }
  }

  if (legacy.length) {
    const target = ownerFile.knowledge;
    let changed = false;
    for (const source of legacy) changed = mergeKnowledge(target, source) || changed;
    if (changed) writeKnowledge(sessionId, target);
  }
  MIGRATED_CONVERSATION_MEMORY.add(sessionId);
}

function readKnowledge(sessionId) {
  ensureDataDir();
  if (sessionId) migrateConversationKnowledge(sessionId);
  const targetPath = knowledgePath(sessionId);
  const loaded = readKnowledgeFile(targetPath);
  if (!loaded.exists) {
    try {
      fs.writeFileSync(targetPath, JSON.stringify(loaded.knowledge, null, 2), { mode: 0o600 });
      trackFile(targetPath);
    } catch (error) {
      console.error(`[KnowledgeGraph] Failed creating knowledge file:`, error.message);
      throw new Error("SIA could not initialize long-term memory. Check the data directory and available storage.");
    }
  }
  return loaded.knowledge;
}

function writeKnowledge(sessionId, data) {
  ensureDataDir();
  data.last_updated = new Date().toISOString();
  const serialized = JSON.stringify(data, null, 2);

  const targetPath = sessionId ? sessionKnowledgePath(sessionId) : GLOBAL_KNOWLEDGE_PATH;
  try {
    const tempPath = `${targetPath}.tmp`;
    fs.writeFileSync(tempPath, serialized, { mode: 0o600 });
    fs.renameSync(tempPath, targetPath);
    trackFile(targetPath);
  } catch (e) {
    console.error(`[KnowledgeGraph] Failed writing knowledge:`, e.message);
    throw new Error("SIA could not save its long-term memory. Check the data directory and available storage.");
  }

  return data;
}

function addFact(sessionId, category, key, value) {
  const k = readKnowledge(sessionId);
  if (category === "user_preference" && key) {
    k.user.preferences[key] = value;
  } else if (category === "contact" && key) {
    k.contacts[key] = value;
  } else if (category === "project" && key) {
    k.projects[key] = value;
  } else {
    k.facts.push({
      id: `fact_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      category: category || "general",
      text: typeof value === "string" ? value : JSON.stringify(value),
      created_at: new Date().toISOString(),
    });
  }
  return writeKnowledge(sessionId, k);
}

function deleteFact(sessionId, factId) {
  const k = readKnowledge(sessionId);
  k.facts = k.facts.filter((f) => f.id !== factId);
  return writeKnowledge(sessionId, k);
}

/**
 * Non-blocking background worker that analyzes conversation turns
 * and extracts new persistent facts into the knowledge graph.
 */
async function extractAndSyncKnowledge(sessionId, userMessage, assistantReply) {
  if (!userMessage || userMessage.length < 5) return;

  const currentKnowledge = readKnowledge(sessionId);

  const extractionPrompt = `You are Sia's long-term memory extraction agent.
Analyze the following conversation turn between User and Sia. Extract any NEW persistent facts, user preferences, projects, contact info, tools, or recurring objectives.

Current Knowledge Graph:
${JSON.stringify(currentKnowledge, null, 2)}

User Message: "${userMessage}"
Assistant Reply: "${assistantReply ? assistantReply.slice(0, 300) : ""}"

Return a JSON object ONLY with any NEW updates to merge (do not duplicate existing knowledge). Schema:
{
  "user_name": string | null,
  "new_preferences": { [key: string]: string },
  "new_contacts": { [nameOrRole: string]: string },
  "new_projects": { [projectName: string]: string },
  "new_facts": [ string ]
}
If no new persistent information was shared, return:
{
  "user_name": null,
  "new_preferences": {},
  "new_contacts": {},
  "new_projects": {},
  "new_facts": []
}`;

  try {
    const rawResult = await callOpenRouter({
      model: getModelForCategory("fast_general", { freeTier: isFreeTierAccount() }).model,
      messages: [{ role: "user", content: extractionPrompt }],
      max_tokens: 400,
      temperature: 0.1,
    });

    const jsonMatch = rawResult.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return;

    const updates = JSON.parse(jsonMatch[0]);
    // Multiple chats can finish extraction out of order. Re-read after the
    // provider call so this result merges with intervening memory writes.
    const latestKnowledge = readKnowledge(sessionId);
    let hasChanges = false;

    if (updates.user_name && updates.user_name !== "Sir" && updates.user_name !== latestKnowledge.user.name) {
      latestKnowledge.user.name = updates.user_name;
      hasChanges = true;
    }

    if (updates.new_preferences && Object.keys(updates.new_preferences).length > 0) {
      for (const [key, value] of Object.entries(updates.new_preferences)) {
        if (latestKnowledge.user.preferences[key] !== value) {
          latestKnowledge.user.preferences[key] = value;
          hasChanges = true;
        }
      }
    }

    if (updates.new_contacts && Object.keys(updates.new_contacts).length > 0) {
      for (const [key, value] of Object.entries(updates.new_contacts)) {
        if (latestKnowledge.contacts[key] !== value) {
          latestKnowledge.contacts[key] = value;
          hasChanges = true;
        }
      }
    }

    if (updates.new_projects && Object.keys(updates.new_projects).length > 0) {
      for (const [key, value] of Object.entries(updates.new_projects)) {
        if (latestKnowledge.projects[key] !== value) {
          latestKnowledge.projects[key] = value;
          hasChanges = true;
        }
      }
    }

    if (Array.isArray(updates.new_facts) && updates.new_facts.length > 0) {
      for (const factText of updates.new_facts) {
        if (typeof factText === "string" && factText.trim().length > 3) {
          const normalizedFact = factText.trim().toLowerCase();
          const isDup = latestKnowledge.facts.some((fact) => String(fact?.text || "").trim().toLowerCase() === normalizedFact);
          if (!isDup) {
            latestKnowledge.facts.push({
              id: `fact_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              category: "extracted",
              text: factText.trim(),
              created_at: new Date().toISOString(),
            });
            hasChanges = true;
          }
        }
      }
    }

    if (hasChanges) {
      console.log(`[KnowledgeGraph] Updated knowledge graph for session ${sessionId}`);
      writeKnowledge(sessionId, latestKnowledge);
    }
  } catch (err) {
    // Extraction is a silent background enhancement; never throw or interrupt conversation
    console.warn(`[KnowledgeGraph] Background extraction error:`, err.message);
  }
}

/**
 * Formats knowledge graph into a concise context block for Sia's system prompt.
 */
function addVerifiedFix(sessionId, issue, resolution, source = "agent_recovery") {
  if (!issue || !resolution) return null;
  const k = readKnowledge(sessionId);
  if (!Array.isArray(k.verified_fixes)) k.verified_fixes = [];
  const normIssue = String(issue).trim();
  const normRes = String(resolution).trim();
  const existing = k.verified_fixes.find((f) => f.issue.toLowerCase() === normIssue.toLowerCase());
  const now = new Date().toISOString();
  if (existing) {
    existing.resolution = normRes;
    existing.source = source;
    existing.updated_at = now;
  } else {
    k.verified_fixes.push({
      id: `fix_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      issue: normIssue,
      resolution: normRes,
      source,
      created_at: now,
      updated_at: now,
    });
    if (k.verified_fixes.length > 50) k.verified_fixes = k.verified_fixes.slice(-50);
  }
  return writeKnowledge(sessionId, k);
}

function formatKnowledgeForPrompt(sessionId) {
  const k = readKnowledge(sessionId);
  const sections = [];

  if (k.user.name && k.user.name !== "Sir") {
    sections.push(`User Name: ${k.user.name}`);
  }

  const prefs = Object.entries(k.user.preferences);
  if (prefs.length > 0) {
    sections.push(`User Preferences: ${prefs.map(([k, v]) => `${k} = ${v}`).join(", ")}`);
  }

  const contacts = Object.entries(k.contacts);
  if (contacts.length > 0) {
    sections.push(`Known Contacts: ${contacts.map(([k, v]) => `${k} (${v})`).join(", ")}`);
  }

  const projects = Object.entries(k.projects);
  if (projects.length > 0) {
    sections.push(`Active Projects: ${projects.map(([k, v]) => `${k}: ${v}`).join("; ")}`);
  }

  if (Array.isArray(k.verified_fixes) && k.verified_fixes.length > 0) {
    const recentFixes = k.verified_fixes.slice(-5).map((f) => `- ${f.issue} => ${f.resolution}`);
    sections.push(`Verified Failure Resolutions:\n${recentFixes.join("\n")}`);
  }

  if (k.facts.length > 0) {
    const recentFacts = k.facts.slice(-8).map((f) => `- ${f.text}`);
    sections.push(`Key User Facts:\n${recentFacts.join("\n")}`);
  }

  return sections.length > 0 ? sections.join("\n\n") : null;
}

module.exports = {
  readKnowledge,
  writeKnowledge,
  migrateConversationKnowledge,
  addFact,
  deleteFact,
  addVerifiedFix,
  extractAndSyncKnowledge,
  formatKnowledgeForPrompt,
};
