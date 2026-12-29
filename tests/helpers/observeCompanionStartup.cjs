// Instrument the real child process for reconnect and replacement tests, without
// printing the one-time code, saved contents or identifiers.
const fs = require("node:fs");
const registry = require.resolve("../../server/deviceControl/actionRegistry");
function observe(target, key, name) {
  const original = target[key];
  target[key] = (...args) => {
    const state = fs.existsSync(process.env.SIA_DESKTOP_COMPANION_STATE_PATH) ? "after save" : "before save";
    const handlers = require.cache[registry] ? "loaded" : "deferred";
    const result = original(...args);
    // The controls runner queues its spawn in a microtask. Synchronize
    // replacement after the launch call, not inside it.
    setImmediate(() => console.log(name + " startup " + state + ", handlers " + handlers));
    return result;
  };
}
observe(require("../../desktop-companion/windowsDictation"), "warmDictation", "speech");
observe(require("../../server/deviceControl/powershellRunner"), "warm", "controls");
const speech = require("../../desktop-companion/windowsDictation");
const disconnect = speech.disconnectDictation;
speech.disconnectDictation = () => { disconnect(); console.log("speech reconnect grace"); };
for (const [target, key, name] of [
  [require("../../desktop-companion/windowsDictation"), "closeDictation", "speech"],
  [require("../../server/deviceControl/powershellRunner"), "close", "controls"],
]) {
  const close = target[key];
  target[key] = () => { close(); console.log(name + " closed"); };
}
