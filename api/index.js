import { once } from "node:events";
import { compileRule } from "../src/compiler.js";
import { createRedisDecider, createRedisStore } from "../src/redis-sessions.js";
import { createApp } from "../src/server.js";

const store = createRedisStore({
  url: process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN,
});
const namespace = "night-watch:" + (process.env.VERCEL_ENV ?? "development");
const app = createApp({ decide: createRedisDecider(store, compileRule, namespace) });

export default async function handler(request, response) {
  const url = new URL(request.url, "http://night-watch");
  if (url.pathname === "/api/index" || url.pathname === "/api") {
    const target = url.searchParams.get("nightWatchRoute");
    if (target === "health" || target === "decide") request.url = "/" + target;
  }
  const finished = once(response, "finish");
  app.emit("request", request, response);
  await finished;
}
