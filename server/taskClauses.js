// Only split explicit commands. Text to type, queries, and quoted payloads
// can contain command-like words without authorizing another action.
const startsAction = /^(?:open|launch|start|switch to|go to|visit|show|list|get|check|what apps are open|system|hardware diagnostic|play|pause|resume|skip|stop|next track|previous track|mute|unmute|volume|set|adjust|turn|increase|decrease|dim|brighten|take|capture|screenshot|minimi[sz]e|maximi[sz]e|restore|lock|close|quit|kill|press|scroll|read|clear|copy|type|send|message|call|search|find|create|delete|remove|move|rename|run|execute|ping|verify|calculate)\b/i;
const startsQuestion = /^(?:tell me|what|who|how|why|when|where|which|explain|calculate|answer)\b/i;
const protectedText = /^(?:type|copy|write|say|dictate|search|find|run command|execute|powershell|cmd|(?:open|launch|switch to|start|go to)\s+.+?\s+and\s+(?:type|search|find|play))\s+/i;
const shopping = /\b(?:cart|basket|checkout|purchase|buy|order|lowest price|cheapest|compare prices)\b/i;
const startsSearch = /^(?:search|find|google|look up)\s+/i;
const separators = /"[^"]*"|“[^”]*”|(?<!\w)'[^']*'|(?:,\s*|\s+)(?:and then|then also|then|after that|and also|and)\s+|\s*;\s*/gi;

function startsTask(text) {
  return startsAction.test(text) || startsQuestion.test(text) || startsSearch.test(text);
}

// Check the query itself, even when shopping words prevent a plan from
// being split. No part of a new instruction should be sent as search text.
function containsAnotherTask(query) {
  for (const match of query.matchAll(separators)) {
    if (/^["“']/.test(match[0])) continue;
    if (startsTask(query.slice(match.index + match[0].length).trim())) return true;
  }
  return false;
}

function isPageTitleRequest(text) {
  return /^(?:read|get|show|tell me)\s+(?:the\s+)?(?:title of (?:the )?(?:current|active) (?:browser )?(?:page|tab)|(?:(?:active|current) )?(?:browser )?(?:page|tab) title)[.?!]*$/i.test(text);
}

// A search immediately after opening a known site belongs on that site.
// Keep an explicitly named second destination as its own instruction.
function linkedSiteSearch(text) {
  const match = text.match(/^(?:open|launch|go to)\s+([a-z0-9.-][a-z0-9.\s-]{0,95}?)(?:,\s*|\s+)(and(?:\s+then)?|then)\s+(?:search(?:\s+for)?|find|look\s+up)\s+(.+)$/i);
  if (!match) return null;
  const site = match[1].trim(), query = match[3].trim();
  const { webSearchUrl } = require("./deviceControl/handlers/system");
  if (match[2].toLowerCase() !== "and") {
    const target = query.match(/\s+(?:on|in)\s+([a-z0-9. -]{1,64})$/i)?.[1];
    const engine = query.match(/^([a-z0-9. -]{1,64}?)\s+for\s+/i)?.[1];
    if (!webSearchUrl(site, "query") || [target, engine].some(name => name && webSearchUrl(name, "query"))) return null;
  }
  return { site, query };
}

function splitCompoundClauses(input) {
  const text = String(input || "").trim();
  const prefix = /^(?:(?:hey |hi |ok )?sia[,\s:]+)?(?:(?:can|could|would) you )?(?:please )?/i;
  const command = text.replace(prefix, "");
  if ((!startsAction.test(command) && !startsSearch.test(command)) || shopping.test(command)) return [text];
  const parts = [];
  let start = 0;
  let linkedSearch = null;
  for (const match of text.matchAll(separators)) {
    if (/^["“']/.test(match[0])) continue;
    const left = text.slice(start, match.index).trim();
    const right = text.slice(match.index + match[0].length).trim();
    const bare = left.replace(prefix, "");
    // A spoken search may end with a request for the resulting tab's
    // title. Never promote arbitrary words in a query to device actions.
    if (linkedSearch || startsSearch.test(bare)) {
      if (/\bthen\b/i.test(match[0]) && isPageTitleRequest(right)) {
        // Removing the title request may reveal an explicit second site
        // ("open A then search for X on B"). Preserve both destinations.
        if (linkedSearch && !linkedSiteSearch(bare)) {
          return [...parts, linkedSearch.open, text.slice(linkedSearch.start, match.index).trim(), right];
        }
        return [...parts, left, right];
      }
      continue;
    }
    if (protectedText.test(bare)) break;
    if (!left || !startsTask(right)) continue;
    if (/^(?:search|find|look up)\s+/i.test(right) && linkedSiteSearch(text.slice(start).trim().replace(prefix, ""))) {
      linkedSearch = { open: left, start: match.index + match[0].length };
      continue;
    }
    if (/^and$/i.test(match[0].trim()) && /^(?:open|launch|start|switch to|go to)\s+/i.test(bare)
        && /^(?:type|search|find|play)\s+/i.test(right)) break;
    parts.push(left);
    start = match.index + match[0].length;
  }
  parts.push(text.slice(start).trim());
  return parts;
}

module.exports = { splitCompoundClauses, startsQuestion, linkedSiteSearch, isPageTitleRequest, containsAnotherTask };
