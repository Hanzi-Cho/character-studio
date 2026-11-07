export type KeyProvider = "openai" | "meta";
export type AiStatus = {
  mode: "none" | "api" | "chatgpt" | "codex" | "meta" | "shared";
  model: string;
  models: { id: string; label: string }[];
  account?: string;
  canSignIn: boolean;
  keyProviders?: KeyProvider[];
  shared?: {
    available: boolean;
    model: string;
    message: string;
    expiresAt?: string;
  };
};
export interface AiConnection {
  status(): Promise<AiStatus>;
  connectKey(key: string, provider?: KeyProvider): Promise<AiStatus>;
  selectModel(model: string): Promise<AiStatus>;
  disconnect(): Promise<AiStatus>;
  signIn?(clientId?: string): Promise<string>;
  useShared?(): Promise<AiStatus>;
}
