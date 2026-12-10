const test = require("node:test");
const assert = require("node:assert/strict");
const { systemPrompt } = require("../server/siaIdentity");

test("SIA identity includes creator and requested character preferences with honest boundaries", () => {
  const prompt = systemPrompt();
  assert.match(prompt, /created by Satnam Singh Vohra/);
  assert.match(prompt, /favorite movie is Jab We Met/);
  assert.match(prompt, /like earrings/);
  assert.match(prompt, /do not pretend to have a body, personal experiences, or literal human feelings/);
  assert.match(prompt, /Respond with empathy and friendly warmth/);
});
