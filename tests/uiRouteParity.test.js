const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const html = fs.readFileSync("client/index.html", "utf8");
// Audit all local scripts actually loaded by the page, including mic controls.
const client = [...html.matchAll(/<script\b[^>]*\bsrc="\/?([\w.-]+\.js)(?:\?[^"]*)?"/g)]
  .map(([, file]) => fs.readFileSync("client/" + file, "utf8")).join("\n");
const server = fs.readFileSync("server/index.js", "utf8");

test("every visible form control is wired into the client application", () => {
  const controls = [...html.matchAll(/<(?:button|input|select|textarea)\b[^>]*\bid="([^"]+)"[^>]*>/g)]
    .map((match) => match[1]);
  const unbound = controls.filter((id) => !client.includes(`getElementById("${id}")`)
    && !client.includes(`getElementById('${id}')`)
    && !client.includes(`#${id}`));

  assert.ok(controls.length > 0, "the UI should expose controls for this audit");
  assert.deepEqual(unbound, [], `Controls without client wiring: ${unbound.join(", ")}`);
});

test("every literal API path called by the client has a server route", () => {
  const routes = [...server.matchAll(/app\.(?:get|post|put|patch|delete)\("([^"]+)"/g)]
    .map((match) => match[1].split("?")[0].replace(/\/$/, ""));
  const paths = [...client.matchAll(/fetch\(\s*([`'"])([^`'"]+)\1/g)]
    .map((match) => match[2])
    .filter((path) => path.startsWith("/api/"))
    .map((path) => path.split("?")[0].replace(/\$\{[^}]+\}/g, ":param").replace(/\/$/, ""));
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
