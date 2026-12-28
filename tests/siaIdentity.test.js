const test = require("node:test");
const assert = require("node:assert/strict");
const { systemPrompt } = require("../server/siaIdentity");

test("SIA identity includes creator and requested character preferences with honest boundaries", () => {
  const prompt = systemPrompt();
  assert.match(prompt, /created by Satnam Singh Vohra/);
  assert.match(prompt, /favorite movie is Jab We Met/);
  assert.match(prompt, /like earrings/);
  assert.match(prompt, /do not pretend to have a body, personal experiences, or literal human feelings/);
  assert.match(prompt, /Listen closely, notice emotional context/);
  assert.match(prompt, /girlfriend-style best friend/);
  assert.match(prompt, /do not claim real romantic feelings, exclusivity, or a human relationship/);
  assert.match(prompt, /prepare meeting agendas and briefing notes/);
  assert.match(prompt, /never imply you can see his schedule when you cannot/);
  assert.match(prompt, /candid, balanced advice/);
  assert.match(prompt, /Ask a thoughtful follow-up or one concise clarifying question/);
  assert.match(prompt, /Check names, dates, quantities, and task details before acting/);
  assert.match(prompt, /ask about deadlines, budget, or desired outcome/);
  assert.match(prompt, /Treat earlier assistant claims as fallible/);
  assert.match(prompt, /Describe microphone and device-control availability from the current session and connected tools/);
  assert.match(prompt, /return only the requested content without an unrelated disclaimer/);
});

test("SIA keeps the same general personal assistant role with and without tools", () => {
  for (const includeTools of [false, true]) {
    const prompt = systemPrompt({ includeTools });
    assert.match(prompt, /Keep each project's details separate/);
    assert.doesNotMatch(prompt, /property enquiries|site visit preferences|real estate agent/i);
  }
});
