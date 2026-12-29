"use strict";

const { quickReply } = require("./accounts/quickReply");
const { splitCompoundClauses } = require("./taskClauses");

// Only answer a complete request. Never extract numbers or greetings from
// arbitrary text, commands, quoted messages or an attached document.
function clean(text) {
  return text.trim().replace(/^(?:(?:hey |hi |ok )?sia[,:\s]+)?(?:please\s+)?/i, "")
    .replace(/[?!.,]+$/, "").replace(/\s+/g, " ").replace(/’/g, "'").replace(/−/g, "-").trim();
}

function calculation(text) {
  const expression = clean(text).replace(/^(?:tell me |can you |could you )/i, "")
    .replace(/^what (?!is )/i, "what is ").replace(/ equals$/i, "");
  if (!/\d/.test(expression)) return null;
  const value = quickReply(expression);
  if (value === null) return null;
  const operation = expression.replace(/^(?:what is|what's|calculate|compute) /i, "").replace(/^-?\d+ */, "");
  const kind = /^(?:\+|plus)/i.test(operation) ? "addition"
    : /^(?:-|minus)/i.test(operation) ? "subtraction"
    : /^(?:x|×|\*|times|multiplied)/i.test(operation) ? "multiplication" : "division";
  return { value, kind };
}

function previousCalculation(history, kind) {
  const [request, response] = history.slice(-2);
  if (request?.role !== "user" || response?.role !== "assistant") return null;
  const clauses = splitCompoundClauses(request.content);
  const matches = clauses.map(calculation).map((result, i) => ({ result, i }))
    .filter(({ result }) => result && (!kind || kind === result.kind));
  if (matches.length !== 1) return null;
  const [{ result, i }] = matches;
  // Require the stored answer to agree. A failed or unrelated step must
  // never be presented as a successful result or retried for a recall.
  const recorded = response.content.trim();
  if (clauses.length === 1) return recorded === result.value ? result.value : null;
  const steps = recorded.split("\n\n");
  return steps.length === clauses.length + 1 &&
    steps.at(-1) === "Completed " + clauses.length + " of " + clauses.length + " steps." &&
    steps[i] === (i + 1) + ". " + result.value ? result.value : null;
}

function instantAnswer(input, { timeZone, history } = {}) {
  if (typeof input !== "string" || input.length > 250) return null;
  const text = clean(input);
  const recall = text.replace(/[?.,!]? (?:answer with )?(?:just|only) the number$/i, "")
    .match(/^(?:what(?: was|'s| is) |repeat |tell me )?(?:the |my )?(?:last |previous )?(?:result|answer|total)(?: (?:of|from|to) (?:the |my )?(?:last |previous )?(addition|subtraction|multiplication|division|calculation|sum))?(?: (?:in|from) my (?:previous|last) (?:request|question|message))?(?: again)?$/i);
  let answer;
  if (recall) {
    const op = recall[1]?.toLowerCase();
    answer = previousCalculation(history?.() || [], op === "calculation" ? undefined : op === "sum" ? "addition" : op);
  } else {
    // Use the existing self-contained greeting, date/time and arithmetic
    // rules. Leave capability questions to SIA's full owner workspace.
    if (/^(?:who are you|what can you do|help)$/i.test(text)) return null;
    answer = quickReply(/^today's date$/i.test(text) ? "date" : text, timeZone) ?? calculation(text)?.value;
  }
  if (!answer) return null;
  return {
    ok: true, answer,
    routing: {
      category: "general", classifiedBy: "instant_answer", model: "sia-direct",
      modelLabel: recall ? "SIA · Chat recall" : "SIA · Direct answer",
      why: recall ? "Checked the previous calculation in this chat." : "Answered directly without a model request.",
    },
  };
}

module.exports = { instantAnswer };
