import { once } from "node:events";
import { createServer } from "node:http";

// Reads only what the installed desktop supplied in this request. No model or account is used.
function answer(prompt, selectSources) {
  const question = prompt.trim().split("\n").at(-1)?.trim();
  if (question?.startsWith("O marcador do projeto fictício é IPÊ-27")) return "IPÊ-27";
  const records = prompt
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  if (question === "Qual foi o marcador?") {
    const declaration = records.find(
      (r) => r.author === "user" && /O marcador do projeto fictício é IPÊ-27/iu.test(r.text),
    );
    if (selectSources)
      return JSON.stringify({
        explanation: "",
        sources: declaration?.key ? [declaration.key] : [],
        unresolved: [],
      });
    return declaration || /O marcador do projeto fictício é IPÊ-27/iu.test(prompt)
      ? "IPÊ-27"
      : "Falta a fonte.";
  }
  if (question?.startsWith("Qual é o teto vigente")) {
    const decision = records.find(
      (r) => r.author === "user" && r.kind === "decision" && /35 mil/iu.test(r.text),
    );
    const offer = records.find(
      (r) => r.author === "user" && /32 mil/iu.test(r.text) && /pendente/iu.test(r.text),
    );
    if (selectSources)
      return JSON.stringify({
        explanation: "",
        unresolved: [],
        sources: [decision?.key, offer?.key].filter(Boolean),
      });
    return decision?.sourceId && offer
      ? `Teto de R$ 35 mil. Origem: ${decision.sourceId}. Compra pendente.`
      : "Faltam os registros da decisão ou da oferta.";
  }
  return "OK";
}

export async function openDesktopModelFixture() {
  const model = "pilot-fixture";
  const server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    try {
      let payload;
      if (request.method === "GET" && request.url === "/v1/models") {
        payload = { data: [{ id: model }] };
      } else if (request.method === "POST" && request.url === "/api/show") {
        payload = { capabilities: ["completion"] };
      } else if (request.method === "POST" && request.url === "/v1/chat/completions") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (body.model !== model) throw Error("Unexpected fixture model");
        const content = answer(
          body.messages.at(-1).content,
          body.response_format?.json_schema?.name === "memory_sources",
        );
        payload = { choices: [{ message: { role: "assistant", content } }] };
      } else {
        response.writeHead(404).end();
        return;
      }
      response.end(JSON.stringify(payload));
    } catch {
      response.writeHead(400).end(JSON.stringify({ error: "Invalid synthetic request" }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    env: {
      OPENBOT_PILOT_OLLAMA_MODEL: model,
      OPENBOT_PILOT_OLLAMA_ENDPOINT: `http://127.0.0.1:${server.address().port}/v1`,
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Only the disposable synthetic Windows pilot uses this observer. Forward just its local Ollama routes.
export async function observeDesktopPilotModel(endpoint) {
  const origin = new URL(endpoint);
  if (
    origin.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) ||
    origin.username ||
    origin.password
  )
    throw Error("The pilot observer requires an unauthenticated loopback Ollama.");
  const routes = new Map([
    ["/v1/models", "GET"],
    ["/api/show", "POST"],
    ["/v1/chat/completions", "POST"],
  ]);
  const server = createServer(async (request, response) => {
    if (routes.get(request.url) !== request.method) return response.writeHead(404).end();
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const upstream = await fetch(new URL(request.url, origin.origin), {
        method: request.method,
        headers: { "Content-Type": "application/json" },
        body: body.length ? body : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(250000),
      });
      const bytes = Buffer.from(await upstream.arrayBuffer());
      if (
        request.url === "/v1/chat/completions" &&
        JSON.parse(body).response_format?.json_schema?.name === "memory_sources"
      ) {
        const payload = JSON.parse(bytes);
        const choice = payload.choices?.[0];
        const content =
          typeof choice?.message?.content === "string"
            ? choice.message.content
                .replace(/<think>[\s\S]*?(?:<\/think>|$)/giu, "")
                .slice(0, 12000)
            : null;
        console.log(
          "M01 synthetic model response",
          JSON.stringify({ http: upstream.status, finish: choice?.finish_reason ?? null, content }),
        );
      }
      response.writeHead(upstream.status, { "Content-Type": "application/json" }).end(bytes);
    } catch {
      response.writeHead(502).end(JSON.stringify({ error: "The loopback pilot request failed." }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    env: { OPENBOT_PILOT_OLLAMA_ENDPOINT: `http://127.0.0.1:${server.address().port}/v1` },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
