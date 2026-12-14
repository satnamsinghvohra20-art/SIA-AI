function createFallbackRateLimitStore(primaryStore, fallbackStore, onFallback = () => {}) {
  let usingFallback = false;

  function activateFallback(error) {
    if (usingFallback) return;
    usingFallback = true;
    try { onFallback(error); } catch (_) { /* Logging must not disable the local limiter. */ }
  }

  async function call(method, ...args) {
    if (usingFallback) return fallbackStore[method](...args);
    try {
      return await primaryStore[method](...args);
    } catch (error) {
      activateFallback(error);
      return fallbackStore[method](...args);
    }
  }

  return {
    async init(options) {
      fallbackStore.init?.(options);
      try {
        await primaryStore.init?.(options);
      } catch (error) {
        activateFallback(error);
      }
    },
    increment(key) { return call("increment", key); },
    decrement(key) { return call("decrement", key); },
    resetKey(key) { return call("resetKey", key); },
    get(key) { return call("get", key); },
    async shutdown() {
      await Promise.allSettled([
        Promise.resolve().then(() => primaryStore.shutdown?.()),
        Promise.resolve().then(() => fallbackStore.shutdown?.()),
      ]);
    },
  };
}

module.exports = { createFallbackRateLimitStore };
