// Usage: bun scripts/pilot/local-provider.ts ollama qwen3:8b [loopback URL]
import { ChatAgentClient } from "../../src/backend/chat-agent-client";
import { getRecord, getString } from "../../src/backend/protocol";
import { probeProvider } from "../../src/backend/provider-chat";
import { chatModelId, DEFAULT_ENDPOINTS, isLocalProvider } from "../../src/shared/providers";

const [provider, model, endpoint] = process.argv.slice(2);
if (!isLocalProvider(provider) || !model)
  throw new Error("Supply ollama or lmstudio and the installed model ID.");
const config = {
  provider,
  model,
  endpoint: endpoint || DEFAULT_ENDPOINTS[provider],
  allowFileTool: false,
};
const supported = await probeProvider({ ...config, allowFileTool: true });
const client = new ChatAgentClient(config, () => ({
  available: () => false,
  read: async () => {
    throw new Error("No file granted.");
  },
}));
client.start();
try {
  const thread = (await client.request<{ thread: { id: string } }>("thread/start", {})).thread;
  async function turn(text: string, cancel: boolean) {
    let answer: string | null = null;
    let usage: unknown = null;
    let done!: (result: { status: string | null; answer: string | null; usage: unknown }) => void;
    let fail!: (error: Error) => void;
    const completion = new Promise<{
      status: string | null;
      answer: string | null;
      usage: unknown;
    }>((resolve, reject) => {
      done = resolve;
      fail = reject;
    });
    const listener = (event: import("../../src/backend/protocol").AppServerNotification) => {
      if (event.method === "item/completed")
        answer = getString(getRecord(event.params, "item"), "text");
      if (event.method === "provider/usage") usage = event.params;
      if (event.method === "turn/completed")
        done({ status: getString(getRecord(event.params, "turn"), "status"), answer, usage });
    };
    client.on("notification", listener);
    const timer = setTimeout(() => fail(new Error("Provider did not complete in time.")), 180000);
    try {
      const result = await client.request<{ turn: { id: string } }>("turn/start", {
        threadId: thread.id,
        model: chatModelId(config),
        input: [{ type: "text", text }],
      });
      if (cancel) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await client.request("turn/interrupt", { threadId: thread.id, turnId: result.turn.id });
      }
      return { id: result.turn.id, ...(await completion) };
    } finally {
      clearTimeout(timer);
      client.off("notification", listener);
    }
  }
  const first = await turn(
    "Liste 100 formas de pesquisar astronomia com um observatório fictício.",
    true,
  );
  const second = await turn(
    "/no_think\nO marcador do projeto fictício é IPÊ-27. Responda apenas com o marcador.",
    false,
  );
  console.log(
    JSON.stringify(
      { provider, model, destination: config.endpoint, supportsFile: supported, first, second },
      null,
      2,
    ),
  );
  if (
    first.status !== "interrupted" ||
    second.status !== "completed" ||
    second.answer?.trim() !== "IPÊ-27" ||
    first.id === second.id
  )
    process.exitCode = 1;
} finally {
  await client.stop();
}
