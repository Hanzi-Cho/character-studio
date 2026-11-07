import { z } from "zod";
import { CharacterSchema } from "../src/domain/character.js";
import { MetaCommandInterpreter } from "./MetaCommandInterpreter.js";

export interface QuotaDatabase {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<unknown>;
      first<T>(): Promise<T | null>;
    };
  };
}
export type PublicAiEnv = {
  DB?: QuotaDatabase;
  META_API_KEY?: string;
  PUBLIC_AI_ENABLED?: string;
  PUBLIC_AI_MODEL?: string;
  PUBLIC_AI_EXPIRES_AT?: string;
  RATE_LIMIT_SALT?: string;
  PUBLIC_AI_ORIGIN?: string;
};
const MODELS = new Set(["muse-spark-1.3", "muse-spark-1.2", "muse-spark-1.1"]);
const MAX_REQUEST_BYTES = 24_000;
const InputSchema = z
  .object({
    requestId: z.uuid(),
    text: z.string().trim().min(1).max(1_000),
    document: CharacterSchema,
  })
  .strict();

async function limitedText(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("invalid_input");
  const decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_REQUEST_BYTES) throw new Error("input_too_large");
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function config(env: PublicAiEnv, now: number) {
  const expiresAt = env.PUBLIC_AI_EXPIRES_AT ?? "";
  const expires = Date.parse(expiresAt);
  const model = env.PUBLIC_AI_MODEL ?? "";
  return {
    model,
    expiresAt,
    available:
      env.PUBLIC_AI_ENABLED === "true" &&
      !!env.META_API_KEY &&
      !!env.DB &&
      (env.RATE_LIMIT_SALT?.length ?? 0) >= 32 &&
      MODELS.has(model) &&
      Number.isFinite(expires) &&
      now < expires,
  };
}
async function clientHash(ip: string, salt: string, now: number) {
  // Rotate pseudonyms daily. Do not retain raw IPs, prompts or character documents.
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const hash = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${Math.floor(now / 86_400_000)}:${ip}`),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Stateless inference only; SQLite triggers reserve persistent quotas atomically. */
export function createPublicAiHandler(
  fetcher: typeof fetch = (...args) => fetch(...args),
  now = Date.now,
) {
  return async (request: Request, env: PublicAiEnv): Promise<Response> => {
    const origin = request.headers.get("Origin");
    const allowedOrigin = env.PUBLIC_AI_ORIGIN ?? "https://hanzi-cho.github.io";
    const cors = origin === allowedOrigin;
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      Vary: "Origin",
      ...(cors ? { "Access-Control-Allow-Origin": allowedOrigin } : {}),
    };
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status, headers });
    const path = new URL(request.url).pathname.replace(/\/$/, "");
    if (request.method === "OPTIONS") {
      if (!cors)
        return json(
          { error: "이 사이트에서는 공용 AI를 사용할 수 없어요." },
          403,
        );
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "600",
        },
      });
    }
    if (path === "" && request.method === "GET")
      return json({
        service: "Character Studio public AI",
        documentation: "https://github.com/Hanzi-Cho/character-studio",
        inference: "/interpret",
      });
    const current = config(env, now());
    if (path === "/status" && request.method === "GET") {
      let available = current.available;
      if (available) {
        try {
          const row = await env
            .DB!.prepare("SELECT count(*) AS used FROM public_ai_requests")
            .bind()
            .first<{ used: number }>();
          available = !!row && row.used < 100;
        } catch {
          available = false;
        }
      }
      return json({
        available,
        model: current.model,
        expiresAt: current.expiresAt,
        message: available
          ? "키 없이 공용 Meta AI로 편집할 수 있어요. 체험 한도가 있어요."
          : "공용 AI 체험이 준비 중이거나 한도·운영 기간이 끝났어요. 예문 또는 내 AI 연결을 이용해 주세요.",
      });
    }
    if (path !== "/interpret")
      return json({ error: "요청 경로를 찾지 못했어요." }, 404);
    if (request.method !== "POST")
      return json({ error: "POST 요청만 지원해요." }, 405);
    if (!cors)
      return json(
        { error: "이 사이트에서는 공용 AI를 사용할 수 없어요." },
        403,
      );
    if (!current.available)
      return json(
        {
          error:
            "공용 AI 체험이 준비 중이거나 운영 기간이 끝났어요. 예문 또는 내 AI 연결을 이용해 주세요.",
        },
        503,
      );
    if (
      !request.headers
        .get("Content-Type")
        ?.toLowerCase()
        .startsWith("application/json")
    )
      return json({ error: "JSON 형식으로 요청해 주세요." }, 415);
    // Cloudflare supplies this header; never trust a browser-generated visitor ID for quota.
    const ip = request.headers.get("CF-Connecting-IP");
    if (!ip || ip.length > 100)
      return json(
        { error: "접속 정보를 확인하지 못해 공용 AI 요청을 중단했어요." },
        503,
      );
    let input: z.infer<typeof InputSchema>;
    try {
      input = InputSchema.parse(JSON.parse(await limitedText(request)));
      if (
        new TextEncoder().encode(JSON.stringify(input.document)).byteLength >
        16_000
      )
        throw new Error("input_too_large");
    } catch (error) {
      return json(
        {
          error:
            error instanceof Error && error.message === "input_too_large"
              ? "캐릭터나 요청이 너무 커요. 요청을 줄이거나 내 AI를 연결해 주세요."
              : "텍스트와 캐릭터 설정을 확인해 주세요. 이미지는 내 AI 연결에서 이용할 수 있어요.",
        },
        400,
      );
    }
    try {
      const timestamp = now();
      const client = await clientHash(ip, env.RATE_LIMIT_SALT!, timestamp);
      await env
        .DB!.prepare(
          "INSERT INTO public_ai_requests (id, client_hash, created_at) VALUES (?, ?, ?)",
        )
        .bind(input.requestId, client, timestamp)
        .run();
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/quota_client_minute/.test(message)) {
        headers["Retry-After"] = "60";
        return json(
          {
            error:
              "잠시 쉬었다가 보내주세요. 공용 AI는 접속 주소당 1분에 3회까지 사용할 수 있어요.",
          },
          429,
        );
      }
      if (/quota_client_day/.test(message))
        return json(
          {
            error:
              "오늘의 공용 AI 체험 한도에 도달했어요. 내 AI 연결이나 예문은 계속 사용할 수 있어요.",
          },
          429,
        );
      if (/quota_total|quota_day/.test(message))
        return json(
          {
            error:
              "공용 AI 체험 한도가 끝났어요. 내 AI 연결이나 예문을 이용해 주세요.",
          },
          429,
        );
      if (/UNIQUE|PRIMARY KEY/.test(message))
        return json(
          { error: "이미 접수한 요청이에요. 중복 호출하지 않았어요." },
          409,
        );
      // A storage failure must never become unmetered inference.
      return json(
        { error: "공용 AI 사용량을 확인하지 못해 요청을 중단했어요." },
        503,
      );
    }
    try {
      const boundedFetch: typeof fetch = (url, init) => {
        if (
          typeof init?.body === "string" &&
          new TextEncoder().encode(init.body).byteLength > 48_000
        )
          throw new Error("요청이 너무 커서 AI에 전송하지 않았어요.");
        return fetcher(url, {
          ...init,
          signal: AbortSignal.any([
            request.signal,
            ...(init?.signal ? [init.signal] : []),
            AbortSignal.timeout(90_000),
          ]),
        });
      };
      const interpreter = new MetaCommandInterpreter(
        boundedFetch,
        4096,
        "public-json",
      );
      // The server model is fixed; visitors cannot substitute a costly model or endpoint.
      await interpreter.connectKey(env.META_API_KEY!);
      await interpreter.selectModel(current.model);
      const result = await interpreter.interpret(input.text, input.document);
      const plan = result.audit.plan;
      if (
        plan.action !== "edit" ||
        plan.operations.some(
          ({ op }) => op === "clear_parts" || op === "load_base",
        )
      )
        return json(
          {
            error:
              "공용 AI는 전체 모습을 바꾸지 않았어요. 초기화·기본 모델 변경은 편집기의 버튼을 사용해 주세요.",
          },
          422,
        );
      if (
        plan.operations.some(({ op }) => op === "remove_part") &&
        !/빼|제거|삭제|지워|없애|떼|대신|교체|remove|delete|replace|take off/i.test(
          input.text,
        )
      )
        return json(
          { error: "요청하지 않은 장식 삭제가 포함되어 적용하지 않았어요." },
          422,
        );
      return json({ plan: result.audit.plan, model: current.model });
    } catch (error) {
      const message =
        error instanceof Error &&
        !(error instanceof z.ZodError) &&
        error.message.length <= 300
          ? error.message
          : "AI 편집안을 확인하지 못했어요. 모습은 보존했어요. 요청을 간단히 바꿔 주세요.";
      return json({ error: message }, 502);
    }
  };
}

export default { fetch: createPublicAiHandler() };
