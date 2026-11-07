import type {
  AiConnection,
  AiStatus,
  KeyProvider,
} from "../src/application/aiConnection.js";
import type { CommandInterpreter } from "../src/application/ports.js";
import type { CharacterDocument } from "../src/domain/character.js";
import type { ReferenceImage } from "../src/domain/referenceImages.js";
import type { MetaCommandInterpreter } from "./MetaCommandInterpreter.js";

export interface LocalAiConnection extends AiConnection, CommandInterpreter {
  signIn(clientId?: string, port?: number): Promise<string>;
  callback(params: URLSearchParams): Promise<void>;
}

/** Routes providers without changing the existing ChatGPT OAuth or OpenAI implementation. */
export class StudioAiConnection implements LocalAiConnection {
  private active: KeyProvider = "openai";
  private epoch = 0;
  constructor(
    private openai: LocalAiConnection,
    private meta: MetaCommandInterpreter,
  ) {}

  async status(): Promise<AiStatus> {
    const legacy = await this.openai.status();
    return {
      ...legacy,
      ...(this.active === "meta" ? await this.meta.status() : {}),
      canSignIn: legacy.canSignIn,
      keyProviders: ["openai", "meta"],
    };
  }

  async connectKey(key: string, provider: KeyProvider = "openai") {
    if (!["openai", "meta"].includes(provider))
      throw new Error("지원하는 AI 공급자를 선택해 주세요.");
    const epoch = ++this.epoch;
    await this.meta.disconnect();
    await this.openai.disconnect();
    if (epoch !== this.epoch) throw new Error("AI 연결이 취소되었어요.");
    this.active = provider;
    await (provider === "meta" ? this.meta : this.openai).connectKey(key);
    if (epoch !== this.epoch) throw new Error("AI 연결이 취소되었어요.");
    return this.status();
  }

  async selectModel(model: string) {
    await (this.active === "meta" ? this.meta : this.openai).selectModel(model);
    return this.status();
  }

  async disconnect() {
    const epoch = ++this.epoch;
    await this.meta.disconnect();
    await this.openai.disconnect();
    // A slow remote OAuth revocation must not replace a newer provider selection.
    if (epoch === this.epoch) this.active = "openai";
    return this.status();
  }

  async signIn(clientId?: string, port?: number) {
    this.epoch++;
    await this.meta.disconnect();
    this.active = "openai";
    return this.openai.signIn(clientId, port);
  }

  async callback(params: URLSearchParams) {
    await this.openai.callback(params);
  }

  async interpret(
    text: string,
    document: CharacterDocument,
    images: ReferenceImage[] = [],
  ) {
    const epoch = this.epoch;
    const command = await (
      this.active === "meta" ? this.meta : this.openai
    ).interpret(text, document, images);
    if (epoch !== this.epoch)
      throw new Error("AI 연결이 바뀌어 이전 응답을 적용하지 않았어요.");
    return command;
  }
}
