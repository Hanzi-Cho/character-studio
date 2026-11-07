import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MetaCommandInterpreter } from "../server/MetaCommandInterpreter.js";
import {
  StudioAiConnection,
  type LocalAiConnection,
} from "../server/StudioAiConnection.js";
import { CharacterService } from "../src/application/CharacterService.js";
import { CharacterStore } from "../server/store.js";
import { DEFAULT_CHARACTER } from "../src/domain/character.js";
import { createStudioServer } from "../server/http.js";
import { ExampleCommandInterpreter } from "../src/adapters/ExampleCommandInterpreter.js";
import { COMMAND_EXAMPLES } from "../src/domain/commandExamples.js";
import type { AiStatus } from "../src/application/aiConnection.js";
import type { Command } from "../src/domain/character.js";

// Fictional credentials and model IDs: every API response is injected, never sent to a provider.
const KEY = "meta-fixture-credential-never-stored";
const MODEL = "fixture-text-model";
const catalog = () =>
  Response.json({
    object: "list",
    data: [{ id: MODEL }, { id: "fixture-other-model" }],
  });
const plan = {
  action: "edit",
  message: "민트색 몸과 웃는 표정으로 바꿨어요.",
  operations: [
    { op: "set", key: "bodyColor", value: "#aaddcc" },
    { op: "set", key: "expression", value: "happy" },
  ],
};
const completed = (
  value: unknown = plan,
  extras: Record<string, unknown> = {},
) =>
  Response.json({
    model: MODEL,
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify(value) },
        ...extras,
      },
    ],
  });
const connect = async (ai: MetaCommandInterpreter) => {
  await ai.connectKey(KEY);
  await ai.selectModel(MODEL);
};
const legacy = (): LocalAiConnection & { calls: string[] } => {
  let mode: AiStatus["mode"] = "none";
  return {
    calls: [],
    async status() {
      return {
        mode,
        model: mode === "none" ? "" : "legacy-model",
        models: [],
        canSignIn: true,
      };
    },
    async connectKey() {
      this.calls.push("connect");
      mode = "api";
      return this.status();
    },
    async selectModel() {
      return this.status();
    },
    async disconnect() {
      this.calls.push("disconnect");
      mode = "none";
      return this.status();
    },
    async signIn(_client, port) {
      this.calls.push(`signIn:${port}`);
      return "https://auth.example.test/authorize";
    },
    async callback() {
      this.calls.push("callback");
      mode = "chatgpt";
    },
    async interpret() {
      this.calls.push("interpret");
      return {
        type: "patch",
        patch: { name: "기존 연결" },
        summary: "기존 연결",
      } as Command;
    },
  };
};

test("Meta uses the official catalog and Chat Completions contract, requires explicit model selection, and reuses validated plans", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const ai = new MetaCommandInterpreter(async (url, init) => {
    calls.push({ url: String(url), init });
    return String(url).endsWith("/models") ? catalog() : completed();
  });
  const status = await ai.connectKey(KEY);
  assert.equal(status.mode, "meta");
  assert.equal(status.model, "");
  await assert.rejects(
    () => ai.interpret("자유 문장", DEFAULT_CHARACTER),
    /모델을 선택/,
  );
  assert.equal(calls.length, 1);
  await assert.rejects(() => ai.selectModel("guessed-model"), /목록/);
  await ai.selectModel(MODEL);
  const command = await ai.interpret(
    "민트색에 활짝 웃는 모습으로 바꿔줘",
    DEFAULT_CHARACTER,
  );
  assert.equal(calls[0].url, "https://api.meta.ai/v1/models");
  assert.equal(calls[1].url, "https://api.meta.ai/v1/chat/completions");
  const body = JSON.parse(String(calls[1].init?.body));
  assert.equal((calls[1].init?.headers as any).Authorization, `Bearer ${KEY}`);
  assert.equal(body.model, MODEL);
  assert.equal(body.messages[0].role, "system");
  assert.ok(
    body.messages[1].content.includes(JSON.stringify(DEFAULT_CHARACTER)),
  );
  assert.equal(body.stream, false);
  assert.equal(body.store, false);
  assert.equal(body.response_format.type, "json_schema");
  assert.equal(body.response_format.json_schema.strict, true);
  assert.equal(body.text, undefined);
  const inspectSchema = (node: any) => {
    if (!node || typeof node !== "object") return;
    assert.equal(node.oneOf, undefined);
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual(
        [...node.required].sort(),
        Object.keys(node.properties).sort(),
      );
    }
    for (const child of Object.values(node)) inspectSchema(child);
  };
  inspectSchema(body.response_format.json_schema.schema);
  assert.equal(command.type, "patch");
  assert.equal(command.audit.provider, "meta");
  assert.equal(command.audit.model, MODEL);
  assert.ok(!JSON.stringify(await ai.status()).includes(KEY));
  await ai.disconnect();
  await assert.rejects(
    () => ai.interpret("이후 요청", DEFAULT_CHARACTER),
    /먼저 Meta/,
  );
});

test("Meta text-only boundary refuses references before making a model request", async () => {
  let calls = 0;
  const ai = new MetaCommandInterpreter(async () => {
    calls++;
    return catalog();
  });
  await connect(ai);
  await assert.rejects(
    () =>
      ai.interpret("이 이미지로", DEFAULT_CHARACTER, [
        {
          name: "reference.png",
          dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
        },
      ]),
    /텍스트 편집만/,
  );
  assert.equal(calls, 1);
});

test("Meta incomplete, refused, tool-call and malformed completions never mutate persisted state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "character-meta-invalid-"));
  try {
    const path = join(dir, "character.json");
    let response = completed();
    const ai = new MetaCommandInterpreter(async (url) =>
      String(url).endsWith("/models") ? catalog() : response,
    );
    await connect(ai);
    const service = new CharacterService(new CharacterStore(path), ai);
    service.patch({ name: "보존할 캐릭터" }, 0);
    const before = service.read();
    const saved = readFileSync(path, "utf8");
    const attempts = [
      completed(plan, { finish_reason: "length" }),
      completed(plan, {
        message: { content: JSON.stringify(plan), refusal: "No" },
      }),
      completed(plan, {
        message: { content: JSON.stringify(plan), tool_calls: [{ id: "x" }] },
      }),
      completed(plan, { message: { content: "not JSON" } }),
      completed({
        ...plan,
        operations: [{ op: "set", key: "expression", value: "unsupported" }],
      }),
      completed({
        ...plan,
        operations: [{ op: "set", key: "bodyWidth", value: 999 }],
      }),
      completed({ ...plan, operations: [{ op: "run_python", code: "bad" }] }),
      Response.json({ choices: [] }),
    ];
    for (const attempt of attempts) {
      response = attempt;
      await assert.rejects(() =>
        service.command("새로운 자유 요청", before.revision),
      );
      assert.deepEqual(service.read(), before);
      assert.equal(readFileSync(path, "utf8"), saved);
    }
    assert.ok(!readFileSync(path, "utf8").includes(KEY));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Meta authentication, permission, quota, network and oversized-response errors preserve the character", async () => {
  const dir = mkdtempSync(join(tmpdir(), "character-meta-errors-"));
  try {
    let result: Response | Error = completed();
    const ai = new MetaCommandInterpreter(async (url) => {
      if (String(url).endsWith("/models")) return catalog();
      if (result instanceof Error) throw result;
      return result;
    });
    await connect(ai);
    const service = new CharacterService(
      new CharacterStore(join(dir, "character.json")),
      ai,
    );
    const before = service.read();
    for (const [code, message] of [
      [401, /키/],
      [403, /권한/],
      [429, /한도/],
      [400, /구조화/],
      [500, /완료하지/],
    ] as const) {
      result = new Response(`do not expose provider body ${KEY}`, {
        status: code,
      });
      await assert.rejects(
        () => service.command("자유 요청", before.revision),
        message,
      );
      assert.deepEqual(service.read(), before);
    }
    result = new Error(`do not expose raw network error ${KEY}`);
    await assert.rejects(
      () => service.command("자유 요청", before.revision),
      /연결이 중단/,
    );
    result = new Response("x".repeat(1_000_001));
    await assert.rejects(
      () => service.command("자유 요청", before.revision),
      /너무 커서/,
    );
    assert.deepEqual(service.read(), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pending Meta edits cannot overwrite a concurrent revision and compound edits undo atomically", async () => {
  const dir = mkdtempSync(join(tmpdir(), "character-meta-revision-"));
  try {
    let finish!: (response: Response) => void;
    let deferred = true;
    const ai = new MetaCommandInterpreter(async (url) =>
      String(url).endsWith("/models")
        ? catalog()
        : deferred
          ? new Promise<Response>((resolve) => {
              finish = resolve;
            })
          : completed(),
    );
    await connect(ai);
    const service = new CharacterService(
      new CharacterStore(join(dir, "character.json")),
      ai,
    );
    const pending = service.command("기다리는 자유 요청", 0);
    const direct = service.patch({ name: "먼저 저장된 이름" }, 0);
    finish(completed());
    await assert.rejects(() => pending, /다른 곳|변경|최신/);
    assert.deepEqual(service.read(), direct);
    deferred = false;
    const changed = await service.command("복합 자유 요청", direct.revision);
    assert.equal(changed.document.bodyColor, "#aaddcc");
    assert.equal(changed.document.expression, "happy");
    assert.equal(changed.document.name, direct.document.name);
    assert.deepEqual(changed.document.base, direct.document.base);
    assert.deepEqual(
      service.action("undo", changed.revision).document,
      direct.document,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("disconnect, model selection and provider switching invalidate late responses, preserving the legacy route", async () => {
  let finish!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  const meta = new MetaCommandInterpreter(async (url, init) =>
    String(url).endsWith("/models")
      ? catalog()
      : new Promise<Response>((resolve) => {
          finish = resolve;
          signal = init?.signal ?? undefined;
        }),
  );
  await connect(meta);
  const request = meta.interpret("자유 요청", DEFAULT_CHARACTER);
  await meta.selectModel("fixture-other-model");
  assert.equal(signal?.aborted, true);
  finish(completed());
  await assert.rejects(() => request, /바뀌어/);
  const next = meta.interpret("다음 요청", DEFAULT_CHARACTER);
  await meta.disconnect();
  finish(completed());
  await assert.rejects(() => next, /바뀌어/);

  const old = legacy();
  const router = new StudioAiConnection(old, meta);
  await router.connectKey(KEY, "meta");
  await router.selectModel(MODEL);
  const pending = router.interpret("Meta 자유 요청", DEFAULT_CHARACTER);
  await router.connectKey("fictional-openai-key", "openai");
  finish(completed());
  await assert.rejects(() => pending, /바뀌어/);
  assert.equal((await router.status()).mode, "api");
  assert.equal(
    (await router.interpret("기존 자유 요청", DEFAULT_CHARACTER)).summary,
    "기존 연결",
  );
  assert.equal(
    await router.signIn(undefined, 4321),
    "https://auth.example.test/authorize",
  );
  await router.callback(new URLSearchParams());
  assert.ok(old.calls.includes("signIn:4321"));
  assert.ok(old.calls.includes("callback"));
  assert.equal((await router.status()).mode, "chatgpt");
});

test("Meta connection cannot revive after a cancelled catalog request", async () => {
  let finish!: (response: Response) => void;
  const ai = new MetaCommandInterpreter(
    async () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const connection = ai.connectKey(KEY);
  await ai.disconnect();
  finish(catalog());
  await assert.rejects(() => connection, /취소/);
  assert.equal((await ai.status()).mode, "none");
});

test("a slow legacy revocation cannot replace a newer Meta connection", async () => {
  const old = legacy();
  const originalDisconnect = old.disconnect.bind(old);
  let delay = false;
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  old.disconnect = async () => {
    const status = await originalDisconnect();
    if (delay) {
      delay = false;
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return status;
  };
  const meta = new MetaCommandInterpreter(async () => catalog());
  const router = new StudioAiConnection(old, meta);
  await router.connectKey("fictional-openai-key", "openai");
  delay = true;
  const pending = router.disconnect();
  await waiting;
  await router.connectKey(KEY, "meta");
  await router.selectModel(MODEL);
  release();
  await pending;
  assert.equal((await router.status()).mode, "meta");
  assert.equal((await router.status()).model, MODEL);
});

test("real loopback HTTP routes Meta provider, model, edits, undo, status and keeps preset examples local", async () => {
  const dir = mkdtempSync(join(tmpdir(), "character-meta-http-"));
  let modelCalls = 0;
  const meta = new MetaCommandInterpreter(async (url) => {
    if (String(url).endsWith("/models")) return catalog();
    modelCalls++;
    return completed();
  });
  const router = new StudioAiConnection(legacy(), meta);
  const path = join(dir, "character.json");
  const service = new CharacterService(
    new CharacterStore(path),
    new ExampleCommandInterpreter(router),
  );
  const server = createStudioServer(
    service,
    resolve("dist"),
    { chatMode: "local", model: "" },
    router,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const post = (endpoint: string, data: unknown) =>
    fetch(`${base}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  try {
    const connected = await (
      await post("/api/ai/key", { key: KEY, provider: "meta" })
    ).json();
    assert.equal(connected.mode, "meta");
    assert.deepEqual(connected.keyProviders, ["openai", "meta"]);
    assert.ok(!JSON.stringify(connected).includes(KEY));
    assert.equal(
      (await post("/api/ai/key", { key: KEY, provider: "unknown" })).status,
      400,
    );
    await post("/api/ai/model", { model: MODEL });
    const caps = await (await fetch(`${base}/api/capabilities`)).json();
    assert.equal(caps.chatMode, "meta");
    assert.equal(caps.model, MODEL);
    const edited = await (
      await post("/api/command", {
        text: "자유 문장으로 부드러운 민트색 몸과 웃는 표정으로",
        revision: 0,
      })
    ).json();
    assert.equal(edited.audit.provider, "meta");
    assert.equal(edited.document.expression, "happy");
    assert.equal(modelCalls, 1);
    await post("/api/action", { action: "undo", revision: edited.revision });
    const beforePreset = service.read();
    await post("/api/command", {
      text: COMMAND_EXAMPLES[0].text,
      revision: beforePreset.revision,
    });
    assert.equal(modelCalls, 1);
    await post("/api/ai/disconnect", {});
    assert.equal(
      (await (await fetch(`${base}/api/ai/status`)).json()).mode,
      "none",
    );
    assert.ok(!readFileSync(path, "utf8").includes(KEY));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
