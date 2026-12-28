const { isGreeting } = require("./accounts/quickReply");

// Conversation-scoped LRU. Even a single changed word, number or operator
// can reverse the meaning of a request. Reuse exact prompts only.
class SemanticCache {
  constructor({ maxEntries = 1500, ttlMs = 2 * 60 * 60 * 1000 } = {}) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.cache = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  normalize(text) {
    return typeof text === "string" ? text.trim() : "";
  }

  clearScope(scope) {
    for (const [key, entry] of this.cache) {
      if (entry.scope === scope) this.cache.delete(key);
    }
  }

  isNonCacheable(text) {
    const t = text.toLowerCase();
    const dynamicContext = /\b(?:now|today|tonight|tomorrow|this week|next week|current|currently|latest|recent|live|time|date|weather|news|stock|price|prices|cost|battery|screenshot|screen|clipboard|volume|calendar|meeting|appointment|schedule|inbox|email|unread|message|chat|whatsapp|notification|cart|order|task|reminder|shutdown|restart|delete|move|rename|scroll|click|mouse|type|press)\b/i;
    return isGreeting(t) || dynamicContext.test(t);
  }

  get(rawQuery, { scope, context } = {}) {
    if (!scope || !rawQuery || this.isNonCacheable(rawQuery)) {
      this.misses++;
      return null;
    }

    const norm = this.normalize(rawQuery);
    if (!norm) return null;

    const now = Date.now();
    const cacheKey = `${scope}\0${norm}`;

    const entry = this.cache.get(cacheKey);
    if (entry) {
      this.cache.delete(cacheKey);
      if (now - entry.timestamp < this.ttlMs && entry.context === context) {
        this.cache.set(cacheKey, entry);
        this.hits++;
        const { context: _, ...reply } = entry;
        return { ...reply, fromCache: true, matchType: "exact" };
      }
    }
    this.misses++;
    return null;
  }

  set(rawQuery, data, { scope, context } = {}) {
    if (!scope || !rawQuery || !data || this.isNonCacheable(rawQuery)) return;
    if (data.ok === false || data.taskId || data.pendingConfirmation || data.awaitingConfirmation ||
        data.steps?.length || ["device_control", "autonomous_dag"].includes(data.routing?.category)) return;

    const norm = this.normalize(rawQuery);
    if (!norm) return;
    const cacheKey = `${scope}\0${norm}`;

    this.cache.delete(cacheKey);
    if (this.cache.size >= this.maxEntries) {
      this.cache.delete(this.cache.keys().next().value);
    }
    this.cache.set(cacheKey, {
      answer: data.answer || data.reply,
      routing: data.routing || null,
      steps: [],
      timestamp: data.fromCache ? data.timestamp : Date.now(),
      context,
      scope,
    });
  }

  clear() {
    this.cache.clear();
    this.hits = 0;
    this.misses = 0;
  }

  getStats() {
    const total = this.hits + this.misses;
    const hitRate = total > 0 ? ((this.hits / total) * 100).toFixed(1) : 0;
    return {
      size: this.cache.size,
      maxEntries: this.maxEntries,
      matchType: "exact",
      hits: this.hits,
      misses: this.misses,
      hitRate: `${hitRate}%`,
    };
  }
}

const semanticCache = new SemanticCache();
module.exports = { semanticCache, SemanticCache };
