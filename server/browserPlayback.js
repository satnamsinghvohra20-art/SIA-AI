const browserBridge = require("./deviceControl/browserBridge");
const { normalizeDeviceRequest } = require("./classifier");
const { splitCompoundClauses } = require("./taskClauses");

function containsAnotherTask(query) {
  // The outer "open ... and play" grammar keeps its payload together. Check
  // for unquoted instructions without executing them or sharing them as text.
  return splitCompoundClauses("play " + query).length > 1;
}

function directVideoQuery(input) {
  const text = normalizeDeviceRequest(input).replace(/[.?!]+$/, "").replace(/\s+(?:for me|please)$/i, "").trim();
  const open = text.match(/^(?:(?:open|launch|start|go to)\s+)?(?:youtube|yt)(?:\s+and|\s*,)?\s+(?:play|listen to|watch)\s+(.+)$/i);
  if (open) return open[1].trim();
  const play = text.match(/^(?:play|watch|listen to)\s+(.+?)\s+(?:on|in|using)\s+(?:youtube|yt)$/i);
  if (play) return play[1].trim();
  const before = text.match(/^(?:play|watch|listen to)\s+(?:on\s+)?(?:youtube|yt)\s+(.+)$/i);
  if (before) return before[1].trim();
  // Preserve the existing default service for unspecific song/track requests.
  const plain = text.match(/^(?:play|listen to)\s+(.+)$/i);
  if (!plain || /^(?:or pause|next|previous|pause|playback)$/i.test(plain[1])
      || /\b(?:spotify|song|track|netflix|apple music)\b/i.test(plain[1])) return null;
  return plain[1].trim();
}

// A correction must refer to the immediately preceding turn in this chat.
// Don't send ordinary conversation, a question or older chat history to a site.
function videoRequest(text, history) {
  const direct = directVideoQuery(text);
  if (direct) return direct;
  if (!history || text.length > 150 || !/^[\p{L}\p{M}\p{N} ,'’&.-]+$/u.test(text)
      || !/^(?:(?:no[, ]+)?i meant |instead play |[\p{L}\p{M}\p{N} ,'’&.-]+\s+(?:song|track|video)$)/iu.test(text)
      || /\b(?:don['’]?t|not|never|stop|what|who|when|why|where|how|send|message|write|type|open|find|search|whatsapp|download|delete|cancel|tell|explain|spotify|password|address|email|phone|account|secret|code|pin)\b/i.test(text)) return null;
  const [prompt, reply] = history();
  const age = Date.now() - Date.parse(reply?.at);
  if (prompt?.role !== "user" || reply?.role !== "assistant" || !(age >= 0 && age <= 30 * 60_000)
      || !/\byoutube\b/i.test(reply.content)) return null;
  const prior = directVideoQuery(prompt.content);
  if (!prior) return null;
  const correction = text.replace(/^(?:(?:no[, ]+)?i meant |instead play )/i, "").trim();
  if (correction !== text && (/\b(?:song|video|track)\b/i.test(correction) || /^instead play /i.test(text))) return correction;
  const words = value => value.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const previous = words(prior).filter(word => !/^(?:the|a|on|song|track|video|by|music|official)$/i.test(word));
  const current = words(correction);
  return previous.length && previous.every(word => current.includes(word))
    && current.length > words(prior).length ? correction : null;
}

async function playYouTube(query, sessionId) {
  const params = { app: "youtube", query };
  function failure(error) {
    return { action: "open_app", params, summary: error, result: { ok: false, error } };
  }
  if (containsAnotherTask(query)) return failure("Please put the YouTube title in quotes or send the next task separately. I haven't started playback.");
  if (query.length > 200 || !/[\p{L}\p{N}]/u.test(query) || /^(?:(?:the|a)\s+)?(?:video|music|song|track|it)$/i.test(query)) {
    return failure("Which YouTube video should I play? Give me the title or channel.");
  }
  if (!sessionId || !await browserBridge.waitForPairing(sessionId)) {
    return failure("YouTube playback needs the browser companion. Reconnect SIA Companion in this browser and try again.");
  }
  const url = "https://www.youtube.com/results?search_query=" + encodeURIComponent(query);
  try {
    // Legacy extensions open the search page but supply no playback evidence.
    const result = await browserBridge.sendCommand(sessionId, "SIA_OPEN_URL", { url, playVideo: true });
    if (result?.playing !== true || !/^[\w-]{11}$/.test(result.videoId || "") ||
        !(result.advancedSeconds > 0 && result.advancedSeconds < 2) || typeof result.advancedSeconds !== "number"
        || result.ok === false || result.success === false || result.error) {
      return failure("I couldn't verify YouTube playback. Update SIA Companion and allow access on www.youtube.com.");
    }
    return { action: "open_app", params, summary: "YouTube playback verified for “" + query + "”",
      result: { ok: true, playing: true, videoId: result.videoId, reusedTab: result.reusedTab === true } };
  } catch (error) {
    return failure(error.message || "I couldn't verify YouTube playback. Check the tab before retrying.");
  }
}

module.exports = { videoRequest, playYouTube, containsAnotherTask };
