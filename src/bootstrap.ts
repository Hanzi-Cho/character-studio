import { OpenAiInterpreter } from "./adapters/OpenAiInterpreter.js";
import { HostedAiConnection } from "./adapters/HostedAiConnection.js";
import { BrowserCharacterLibrary } from "./adapters/BrowserCharacterLibrary.js";
import { LocalCommandInterpreter } from "./adapters/LocalCommandInterpreter.js";
import { HttpAiConnection } from "./adapters/HttpAiConnection.js";
import { ChiikawaModel } from "./adapters/ChiikawaModel.js";
import { ThreeCharacterRenderer } from "./adapters/ThreeCharacterRenderer.js";
import { HttpStudioGateway } from "./adapters/HttpStudioGateway.js";
import { BrowserStudioGateway } from "./adapters/BrowserStudioGateway.js";
import { ChatDock } from "./components/ChatDock.js";
import type { StudioRuntime } from "./presentation/ports.js";

/** The only browser composition root choosing concrete transport, model and chat UI. */
export function createStudioRuntime(): StudioRuntime {
  const personal = new OpenAiInterpreter(new LocalCommandInterpreter());
  const ai =
    __WEB_DEMO__ && __PUBLIC_AI_URL__
      ? new HostedAiConnection(personal, __PUBLIC_AI_URL__)
      : personal;
  return {
    library: new BrowserCharacterLibrary(),
    storage: __WEB_DEMO__ ? "browser" : "local",
    ai: __WEB_DEMO__ ? ai : new HttpAiConnection(),
    gateway: __WEB_DEMO__
      ? new BrowserStudioGateway(window, ai, async () => {
          const status = await ai.status();
          return status.mode === "none" ? "browser" : status.mode;
        })
      : new HttpStudioGateway(),
    createRenderer: (host, onError) => {
      const model = new ChiikawaModel();
      try {
        return new ThreeCharacterRenderer(host, onError, model);
      } catch (error) {
        model.dispose();
        throw error;
      }
    },
    ChatPanel: ChatDock,
  };
}
