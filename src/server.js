import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { compileRule } from "./compiler.js";
import { createDecider } from "./sessions.js";
import { error, ok } from "./protocol.js";

function reply(response, { status, body }) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

export function createApp({ compiler = compileRule } = {}) {
  const decide = createDecider(compiler);
  return createServer(async (request, response) => {
    const path = request.url.split("?", 1)[0];
    if (request.method === "GET" && path === "/health") {
      reply(response, ok({ status: "ok" }));
      return;
    }
    if (request.method !== "POST" || path !== "/decide") {
      reply(response, error(404, "NOT_FOUND"));
      return;
    }

    let event;
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      reply(response, error(400, "MALFORMED_JSON"));
      return;
    }

    try {
      reply(response, await decide(event));
    } catch (cause) {
      console.error("Decision processing failed", cause);
      reply(response, error(500, "INTERNAL_ERROR"));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  createApp().listen(port, "0.0.0.0", () => console.log("Night Watch listening on port", port));
}
