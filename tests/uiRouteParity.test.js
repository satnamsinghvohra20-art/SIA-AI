const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const html = ["index", "owner-login", "login", "accounts", "member"].map(page =>
  fs.readFileSync("client/" + page + ".html", "utf8")).join("\n");
// Audit all local scripts actually loaded by the page, including mic controls.
const client = [...html.matchAll(/<script\b[^>]*\bsrc="\/?([\w.-]+\.js)(?:\?[^"]*)?"/g)]
  .map(([, file]) => fs.readFileSync("client/" + file, "utf8")).join("\n");
const server = fs.readFileSync("server/index.js", "utf8");
const accounts = ["router", "google", "owner"].map(file =>
  fs.readFileSync("server/accounts/" + file + ".js", "utf8")).join("\n");

test("every visible form control is wired into the client application", () => {
  const controls = [...html.matchAll(/<(?:button|input|select|textarea)\b[^>]*\bid="([^"]+)"[^>]*>/g)]
    .map((match) => match[1]);
  const unbound = controls.filter((id) => !client.includes(`getElementById("${id}")`)
    && !client.includes(`byId("${id}")`)
    && !client.includes(`getElementById('${id}')`)
    && !client.includes(`#${id}`));

  assert.ok(controls.length > 0, "the UI should expose controls for this audit");
  assert.deepEqual(unbound, [], `Controls without client wiring: ${unbound.join(", ")}`);
});

test("every literal API path called by the client has a server route", () => {
  const routes = [...server.matchAll(/app\.(?:get|post|put|patch|delete)\("([^"]+)"/g)]
    .map((match) => match[1].split("?")[0].replace(/\/$/, ""));
  assert.ok(server.includes('app.use("/api/accounts", accountsRouter)'));
  for (const match of accounts.matchAll(/router\.(?:get|post)\("([^"]+)"/g)) routes.push("/api/accounts" + match[1]);
  // The account helper concatenates a route prefix with each api() argument.
  // Check each resulting URL, without counting the prefix as a request.
  const accountPrefix = client.match(/fetch\("([^"]+)"\s*\+\s*path,/)[1];
  const paths = [...client.matchAll(/fetch\(\s*([`'"])([^`'"]+)\1(?!\s*\+\s*path,)/g)]
    .map((match) => match[2])
    .filter((path) => path.startsWith("/api/"))
    .map((path) => path.split("?")[0].replace(/\$\{[^}]+\}/g, ":param").replace(/\/$/, ""));
  for (const match of client.matchAll(/\b(?:api|submit)\("([\w/-]+)"/g)) paths.push(accountPrefix + match[1]);
  const missing = [...new Set(paths.filter((path) => {
    const pathParts = path.split("/");
    return !routes.some((route) => {
      const routeParts = route.split("/");
      return routeParts.length === pathParts.length
        && routeParts.every((part, index) => part.startsWith(":") || part === pathParts[index]);
    });
  }))];

  assert.ok(paths.length > 0, "the client should call API routes for this audit");
  assert.deepEqual(missing, [], `Client API paths without server routes: ${missing.join(", ")}`);
});
