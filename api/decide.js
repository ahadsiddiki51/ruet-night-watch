import { compileRule } from "../src/compiler.js";
import { createRedisDecider, redisCommandFromEnv } from "../src/redis-sessions.js";

let decide;

export default {
  async fetch(request) {
    if (request.method !== "POST") return Response.json({ error: "NOT_FOUND" }, { status: 404 });
    let event;
    try {
      event = await request.json();
    } catch {
      return Response.json({ error: "MALFORMED_JSON" }, { status: 400 });
    }
    try {
      decide ??= createRedisDecider(redisCommandFromEnv(), compileRule);
      const { body, status } = await decide(event);
      return Response.json(body, { status });
    } catch (cause) {
      console.error("Decision processing failed", cause.message);
      return Response.json({ error: "INTERNAL_ERROR" }, { status: 500 });
    }
  },
};
