const { randomUUID } = require("crypto");
const { ACTIONS } = require("./actionRegistry");

/**
 * Execute only registered device actions. Actions with external or destructive
 * effects always pause for a session-bound approval before their handler runs.
 */
async function executeAction(name, params, { confirmed = false, sessionId = null } = {}) {
  const action = ACTIONS[name];
  if (!action) return { ok: false, error: `Unknown action "${name}"` };

  if (action.risk === "risky" && !confirmed) {
    return {
      ok: false,
      needsConfirmation: true,
      confirmationId: randomUUID(),
      action: name,
      params,
      note: `"${name}" needs your approval before it runs.`,
    };
  }

  try {
    const result = await action.handler(params || {}, { sessionId });
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = { executeAction };
