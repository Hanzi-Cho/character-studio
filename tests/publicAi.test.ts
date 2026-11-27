import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFile } from "node:fs/promises";
import {
  createPublicAiHandler,
  type PublicAiEnv,
  type QuotaDatabase,
} from "../server/PublicAiGateway.js";
import { HostedAiConnection } from "../src/adapters/HostedAiConnection.js";
import { OpenAiInterpreter } from "../src/adapters/OpenAiInterpreter.js";
import { LocalCommandInterpreter } from "../src/adapters/LocalCommandInterpreter.js";
import { BrowserCharacterRepository } from "../src/adapters/BrowserStudioGateway.js";
import { CharacterService } from "../src/application/CharacterService.js";
import { ExampleCommandInterpreter } from "../src/adapters/ExampleCommandInterpreter.js";
import { DEFAULT_CHARACTER } from "../src/domain/character.js";
import { COMMAND_EXAMPLES } from "../src/domain/commandExamples.js";

const instant = Date.parse("2026-11-01T00:00:00Z");
const model = "muse-spark-1.3";
const plan = {
  action: "edit",
  message: "볼만 보라색으로 바꿨어요.",
  operations: [{ op: "set", key: "cheekColor", value: "#aa77cc" }],
};
const origin = "https://hanzi-cho.github.io";
const deadline = "2026-11-25T15:00:00Z";
async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    await readFile(
      new URL("../public-ai/drizzle/0000_public_ai_quota.sql", import.meta.url),
      "utf8",
    ),
  );
  const DB: QuotaDatabase = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async run() {
              return sqlite.prepare(sql).run(...(values as SQLInputValue[]));
            },
            async first<T>() {
              return (sqlite.prepare(sql).get(...(values as SQLInputValue[])) ??
                null) as T | null;
            },
          };
        },
      };
    },
  };
  const env: PublicAiEnv = {
    DB,
    META_API_KEY: "private-fixture-credential",
    PUBLIC_AI_ENABLED: "true",
    PUBLIC_AI_MODEL: model,
    PUBLIC_AI_EXPIRES_AT: deadline,
    RATE_LIMIT_SALT: "a".repeat(64),
  };
  const calls: { url: string; init?: RequestInit }[] = [];
  const upstream: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/models"))
      return Response.json({ data: [{ id: model }] });
    return Response.json({
      choices: [
        { finish_reason: "stop", message: { content: JSON.stringify(plan) } },
      ],
    });
  };
  const handler = createPublicAiHandler(upstream, () => instant);
  const request = (
    body: unknown = {
      requestId: crypto.randomUUID(),
      text: "볼만 연보라색으로 칠해 줘",
      document: DEFAULT_CHARACTER,
    },
    headers = {},
  ) =>
    new Request("https://gateway.test/interpret", {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "CF-Connecting-IP": "192.0.2.1",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  return { sqlite, env, calls, handler, request };
}

test("public gateway uses server-only credentials and validates the real protocol; browser saves atomically and can undo", async () => {
  const f = await fixture();
  try {
    const bridge: typeof fetch = async (url, init) => {
      const request = new Request(url, init);
      request.headers.set("Origin", origin);
      request.headers.set("CF-Connecting-IP", "192.0.2.1");
      return f.handler(request, f.env);
    };
    const personal = new OpenAiInterpreter(new LocalCommandInterpreter());
    const ai = new HostedAiConnection(personal, "https://gateway.test", bridge);
    assert.equal((await ai.status()).mode, "shared");
    assert.equal(f.calls.length, 0, "opening the page does not call a model");
    const memory = new Map<string, string>();
    const repository = new BrowserCharacterRepository(() => ({
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => {
        memory.set(key, value);
      },
    }));
    const service = new CharacterService(
      repository,
      new ExampleCommandInterpreter(ai),
    );
    const before = service.read();
    const after = await service.command(
      "볼만 연보라색으로 칠해 줘",
      before.revision,
    );
    assert.equal(after.document.cheekColor, "#aa77cc");
    assert.equal(after.document.bodyColor, before.document.bodyColor);
    assert.equal(
      f.calls.length,
      2,
      "one model listing and one completion, with no retries",
    );
    const body = JSON.parse(String(f.calls[1].init?.body));
    assert.equal(body.model, model);
    assert.equal(body.max_completion_tokens, 4096);
    assert.equal(body.store, false);
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.tools, undefined);
    assert.equal(
      (f.calls[1].init?.headers as Record<string, string>).Authorization,
      "Bearer private-fixture-credential",
    );
    assert.deepEqual(
      service.action("undo", after.revision).document,
      before.document,
    );
    assert.equal(
      [...memory.values()].join("").includes("private-fixture-credential"),
      false,
    );
    const row = f.sqlite.prepare("SELECT * FROM public_ai_requests").get()!;
    assert.equal(String(row.client_hash).length, 64);
    assert.equal(JSON.stringify(row).includes("192.0.2.1"), false);
  } finally {
    f.sqlite.close();
  }
});

test("gateway rejects origin/input/images/expired or disabled config without calling Meta or consuming quota", async () => {
  const f = await fixture();
  try {
    const valid = {
      requestId: crypto.randomUUID(),
      text: "민트색으로",
      document: DEFAULT_CHARACTER,
    };
    for (const input of [
      { ...valid, model: "muse-wonder-1.0" },
      { ...valid, images: ["private-image"] },
      { ...valid, document: { ...DEFAULT_CHARACTER, bodyWidth: 99 } },
      { ...valid, text: "x".repeat(1001) },
    ]) {
      assert.equal((await f.handler(f.request(input), f.env)).status, 400);
    }
    assert.equal(
      (
        await f.handler(
          f.request(valid, { Origin: "https://attacker.test" }),
          f.env,
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await f.handler(f.request(valid), {
          ...f.env,
          PUBLIC_AI_ENABLED: "false",
        })
      ).status,
      503,
    );
    assert.equal(
      (
        await f.handler(f.request(valid), {
          ...f.env,
          PUBLIC_AI_MODEL: "muse-spark-1.3-contributor",
        })
      ).status,
      503,
    );
    assert.equal(
      (
        await f.handler(f.request(valid), {
          ...f.env,
          PUBLIC_AI_EXPIRES_AT: new Date(instant).toISOString(),
        })
      ).status,
      503,
    );
    assert.equal(
      (await f.handler(f.request(valid, { "CF-Connecting-IP": "" }), f.env))
        .status,
      503,
    );
    assert.equal(f.calls.length, 0);
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS used FROM public_ai_requests").get()!
        .used,
      0,
    );
  } finally {
    f.sqlite.close();
  }
});

test("persistent SQL quotas survive new handlers, reject duplicates and reserve before parallel inference", async () => {
  const f = await fixture();
  try {
    const body = {
      requestId: crypto.randomUUID(),
      text: "보라색 볼",
      document: DEFAULT_CHARACTER,
    };
    assert.equal((await f.handler(f.request(body), f.env)).status, 200);
    assert.equal((await f.handler(f.request(body), f.env)).status, 409);
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => f.handler(f.request(), f.env)),
    );
    assert.deepEqual(
      responses.map((r) => r.status).sort(),
      [200, 200, 429, 429],
    );
    assert.equal(f.calls.length, 6);
    const replacement = createPublicAiHandler(
      async () => {
        throw new Error("must not call");
      },
      () => instant,
    );
    assert.equal((await replacement(f.request(), f.env)).status, 429);
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS used FROM public_ai_requests").get()!
        .used,
      3,
    );
    // Exercise the migration's total cap using distinct callers and times.
    for (let i = 3; i < 100; i++)
      f.sqlite
        .prepare("INSERT INTO public_ai_requests VALUES (?, ?, ?)")
        .run(crypto.randomUUID(), `client-${i}`, instant + i * 60_000);
    assert.throws(
      () =>
        f.sqlite
          .prepare("INSERT INTO public_ai_requests VALUES (?, ?, ?)")
          .run(crypto.randomUUID(), "last", instant),
      /quota_total/,
    );
    assert.equal(
      (await replacement(new Request("https://gateway.test/status"), f.env))
        .status,
      200,
    );
    assert.equal(
      (
        await (
          await replacement(new Request("https://gateway.test/status"), f.env)
        ).json()
      ).available,
      false,
    );
  } finally {
    f.sqlite.close();
  }
});

test("quota storage failure is fail closed; failed/incomplete Meta responses cannot change stored characters", async () => {
  const f = await fixture();
  try {
    const brokenDB = {
      prepare() {
        throw new Error("private database details");
      },
    };
    const failed = await f.handler(f.request(), { ...f.env, DB: brokenDB });
    assert.equal(failed.status, 503);
    assert.equal((await failed.text()).includes("private database"), false);
    assert.equal(f.calls.length, 0);
    const handler = createPublicAiHandler(
      async (url) =>
        String(url).endsWith("/models")
          ? Response.json({ data: [{ id: model }] })
          : Response.json({
              choices: [
                {
                  finish_reason: "length",
                  message: { content: JSON.stringify(plan) },
                },
              ],
            }),
      () => instant,
    );
    const response = await handler(f.request(), f.env);
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /완성하지/);
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS used FROM public_ai_requests").get()!
        .used,
      1,
      "failed calls retain reservation",
    );
  } finally {
    f.sqlite.close();
  }
});

test("syntactically valid but unrequested destructive plans are rejected", async () => {
  const f = await fixture();
  try {
    const handler = createPublicAiHandler(
      async (url) =>
        String(url).endsWith("/models")
          ? Response.json({ data: [{ id: model }] })
          : Response.json({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({
                      action: "edit",
                      message: "장식을 지웠어요.",
                      operations: [{ op: "clear_parts" }],
                    }),
                  },
                },
              ],
            }),
      () => instant,
    );
    const response = await handler(f.request(), f.env);
    assert.equal(response.status, 422);
    assert.equal((await response.json()).plan, undefined);
  } finally {
    f.sqlite.close();
  }
});

test("personal AI override, explicit disconnection, late response and image rejection preserve routing", async () => {
  const personal = new OpenAiInterpreter(
    new LocalCommandInterpreter(),
    async (url) => {
      if (String(url).endsWith("/models"))
        return Response.json({ data: [{ id: "gpt-6.1-sol" }] });
      throw new Error("not expected");
    },
  );
  let finish: ((r: Response) => void) | undefined;
  let posted = false;
  const ai = new HostedAiConnection(
    personal,
    "https://gateway.test",
    async (url) => {
      if (String(url).endsWith("/status"))
        return Response.json({ available: true, model, message: "체험" });
      posted = true;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    },
  );
  assert.equal((await ai.status()).mode, "shared");
  await ai.connectKey("sk-" + "x".repeat(30));
  assert.equal((await ai.status()).mode, "api");
  await ai.disconnect();
  assert.equal((await ai.status()).mode, "none");
  await ai.useShared();
  await assert.rejects(
    ai.interpret("참고 이미지", DEFAULT_CHARACTER, [{} as never]),
    /텍스트 편집만/,
  );
  assert.equal(posted, false);
  const pending = ai.interpret("볼 보라색", DEFAULT_CHARACTER);
  while (!posted) await new Promise((resolve) => setImmediate(resolve));
  await ai.disconnect();
  finish!(Response.json({ plan, model }));
  await assert.rejects(pending, /취소|연결이 바뀌어/);
});

test("unavailable shared AI keeps the prompt local; examples and a user retry survive recovery", async () => {
  const calls: string[] = [];
  let online = false;
  const ai = new HostedAiConnection(
    new OpenAiInterpreter(new LocalCommandInterpreter()),
    "https://gateway.test",
    async (url, init) => {
      calls.push(new URL(String(url)).pathname);
      if (String(url).endsWith("/status")) {
        assert.equal(init?.body, undefined);
        return Response.json({
          available: online,
          model,
          message: "체험 기간을 확인해 주세요.",
        });
      }
      return Response.json({ plan, model });
    },
  );
  const memory = new Map<string, string>();
  const service = new CharacterService(
    new BrowserCharacterRepository(() => ({
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => {
        memory.set(key, value);
      },
    })),
    new ExampleCommandInterpreter(ai),
  );
  const prompt = "볼만 부드러운 연보라색으로 칠해 줘";
  const before = service.read();
  await assert.rejects(service.command(prompt, before.revision), /체험 기간/);
  assert.deepEqual(service.read(), before);
  const offlineEdit = await service.command(
    COMMAND_EXAMPLES[0].text,
    before.revision,
  );
  assert.deepEqual(calls, ["/status"]);
  online = true;
  const retried = await service.command(prompt, offlineEdit.revision);
  assert.deepEqual(calls, ["/status", "/status", "/interpret"]);
  assert.equal(retried.document.cheekColor, "#aa77cc");
});

test("disconnecting while checking availability prevents the pending public edit from being sent", async () => {
  let resolveStatus: ((response: Response) => void) | undefined;
  let posts = 0;
  const status = () =>
    Response.json({ available: true, model, message: "체험 가능" });
  const ai = new HostedAiConnection(
    new OpenAiInterpreter(new LocalCommandInterpreter()),
    "https://gateway.test",
    async (url) => {
      if (String(url).endsWith("/status")) {
        if (resolveStatus) return status();
        return new Promise<Response>((resolve) => {
          resolveStatus = resolve;
        });
      }
      posts++;
      return Response.json({ plan, model });
    },
  );
  const pending = ai.interpret("볼을 연보라색으로", DEFAULT_CHARACTER);
  while (!resolveStatus) await new Promise((resolve) => setImmediate(resolve));
  await ai.disconnect();
  resolveStatus(status());
  await assert.rejects(pending, /연결이 바뀌었어요/);
  assert.equal(posts, 0);
});
