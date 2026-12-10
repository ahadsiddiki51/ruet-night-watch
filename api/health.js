import { redisCommandFromEnv } from "../src/redis-sessions.js";

export default {
  async fetch(request) {
    if (request.method !== "GET") return Response.json({ error: "NOT_FOUND" }, { status: 404 });
    const headers = { "Cache-Control": "no-store" };
    try {
      const command = redisCommandFromEnv();
      if (await command(["PING"], AbortSignal.timeout(3000)) === "PONG") {
        return Response.json({ status: "ok" }, { headers });
      }
    } catch (cause) {
      console.error("Redis readiness check failed", cause.message);
    }
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  },
};
