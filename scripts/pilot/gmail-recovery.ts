import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ConnectorStore } from "../../src/backend/operator-connectors";
import { RoutineService } from "../../src/backend/routines";

const [mode, directory] = process.argv.slice(2);
if (!directory || (mode !== "--send-one" && mode !== "--reconcile"))
  throw new Error(
    "Usage: gmail-recovery --send-one NEW_DIRECTORY | --reconcile EXISTING_DIRECTORY",
  );
const target = process.env.OPENBOT_PILOT_GMAIL_TARGET;
const token = process.env.OPENBOT_PILOT_GMAIL_TOKEN;
if (!target || !token)
  throw new Error("Set the pilot Gmail target and OAuth access token locally.");
const config = { service: "gmail", target, token };
const root = resolve(directory);
const owner = "gmail-recovery-pilot";
if (mode === "--send-one") await mkdir(root, { mode: 0o700 });
else await access(join(root, "routines.sqlite"));

let acceptedId: string | undefined;
if (mode === "--send-one") {
  let attempts = 0;
  const store = new ConnectorStore(root, async (url, options) => {
    const send = options.method === "POST" && url.pathname.endsWith("/messages/send");
    if (send && ++attempts > 1) throw new Error("Unexpected second publication.");
    const response = await fetch(url, options);
    if (send && response.ok) {
      const message = await response.json();
      assert.equal(typeof message.id, "string");
      acceptedId = message.id;
      throw new Error("Lost response after Gmail accepted the message.");
    }
    return response;
  });
  const service = new RoutineService(root, store);
  try {
    const connection = await store.connect(config);
    assert.equal(
      connection.account,
      target,
      "The pilot sends only to the authorized account itself.",
    );
    const draft = service.save(owner, null, 0, {
      name: "Gmail receipt recovery",
      content: "Mensagem fictícia de verificação do recibo do OpenBot. Não é necessário responder.",
      destination: connection.id,
      schedule: null,
      fileId: null,
    });
    const run = service.trigger(owner, draft.id, randomUUID());
    await assert.rejects(service.publish(owner, run.id), /approval/i);
    assert.equal(attempts, 0);
    service.approve(owner, run.id, run.sha256);
    assert.equal((await service.publish(owner, run.id)).state, "uncertain");
    assert.equal(attempts, 1);
    if (!acceptedId)
      throw new Error("No confirmed acceptance. Preserve this profile and use --reconcile.");
  } finally {
    await service.close();
    store.close();
  }
}

const store = new ConnectorStore(root, (url, options) => {
  assert.equal(options.method, "GET", "Recovery must never publish.");
  return fetch(url, options);
});
const service = new RoutineService(root, store);
try {
  const connection = await store.connect(config);
  assert.equal(connection.account, target);
  const runs = service.list(owner).runs;
  assert.equal(runs.length, 1, "Expected the profile of a single pilot publication.");
  let run = runs[0];
  assert.equal(run.destination, connection.id);
  for (const wait of [0, 1000, 3000, 8000, 15000]) {
    if (run.state === "delivered") break;
    await sleep(wait);
    run = await service.reconcile(owner, run.id);
  }
  assert.equal(
    run.state,
    "delivered",
    "Still uncertain. Retry only --reconcile with this profile.",
  );
  assert.ok(run.receipt);
  if (acceptedId) assert.equal(run.receipt, acceptedId, "Different Gmail receipt after recovery.");
  console.log("Recovered the verified delivery receipt. Recovery made no POST requests.");
} finally {
  await service.close();
  store.close();
}
