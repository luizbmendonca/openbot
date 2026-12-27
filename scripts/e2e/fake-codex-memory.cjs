// The memory part of the scripted stand-in for `codex app-server`, used only by
// scripts/memory-e2e.ts, scripts/memory-resume-e2e.ts and scripts/memory-process-e2e.ts:
// scripts/e2e/fake-codex.cjs loads it when OPENBOT_E2E_CODEX_STATE names a file, and hands it every
// message first. Its "model" is also that of the stand-in for Claude (scripts/e2e/fake-claude.cjs).
//
// It imitates what the memory of an agent meets in a real Codex, as src/backend/testing/codex-fake.ts
// does for the tests:
// - a session keeps the tools it was started with, also after a restart; `dynamicTools` at
//   thread/resume is ignored, and a call to a tool it lacks is `unsupported call: <name>` and never
//   reaches Bastion;
// - an MCP server given in thread/resume `config.mcp_servers` is started for a session this process
//   had not loaded, called over HTTP as the namespace `mcp__<server>`, shown as an `mcpToolCall`
//   item and not remembered;
// - thread/read gives back what each turn was sent (clock line and blocks included) and answered, with ids that
//   are not those notified live, and what its commands printed only when the file for that is there (see below);
// - a session that is not in the state file is gone: `no rollout found for thread id <id>`;
// - a session whose instructions begin with BASTION_MEMORY_WORK is Bastion's upkeep: one answer, with
//   its use of tokens, logged as `e2e/upkeep`. Neither is it in the state file nor in a view.
//
// Its "model" is a few rules over the person's words. It knows no answer: a document is read from
// the disk and what it says goes to Bastion only as the result of the command; everything else it
// says is copied from what Bastion sent (the clock line) or returned (the memory tools). When that
// is missing it says so.
//
// What it still has in view of a session is a list, `seen`: the messages as Bastion sent them, the
// answers of the notebook's tools and the commands it ran. A compaction and the end of the process
// leave only the messages, as a real Codex keeps the person's messages and drops what it did: it then
// knows a command was run only if a message of Bastion's says so, and runs it again if none does.
// How it did a job before it knows only from the jobs Bastion lists and the memory it opens (see
// `jobAnswer`): each thing it does with them, it does because a sentence there asks for it.
// With a `window` in the control file (OPENBOT_E2E_CONTROL) it tells its use of the context after
// each turn, and compacts when Bastion asks for it. With `failing` there, a turn does what it would
// and fails before its answer, as when the provider's connection drops.
//
// The state file: { threads: { <id>: { tools: [names], turns: [...] } } }. What a tool returned is
// never in it. When there is a file `<state file>.tools`, it gets the commands of each turn with what
// they printed, { "<thread> <turn>": [items] }, and thread/read gives them back in their turn, as a
// Codex from 0.151.0 on does. The "model" never reads it. The log gets one line of its own for each call of a memory tool, `e2e/memoryAnswer`,
// and of a notebook tool, `e2e/notebookAnswer`, with the text Bastion returned as it came: over HTTP that text is not among the messages received.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MEMORY = "bastion_memory";
const NOTEBOOK = "bastion_notebook";
const CLOCK = /^\[Bastion clock\] (\d{4}-\d{2}-\d{2}) \d{2}:\d{2} ([A-Za-z]+),/;
/** What Bastion may put between the clock line and the message, such as its resume notice. */
const BLOCK = /^\[Bastion ([^\]\n]+)\][^\n]*\n[\s\S]*?\n\[end of Bastion \1\]\n\n/;
/** What the first message after a change of provider brings of the conversation before it. */
const TRANSCRIPT = /^\[Bastion\] [^\n]*\n<transcript>\n[\s\S]*?\n<\/transcript>\n\n/;
/** A line of a memory tool: `#<id> [<date> <time> <weekday>] <who>: <excerpt>`. */
const ENTRY = /^#\d+ \[([^\]]+)\] ([^:]+): (.*)$/;
/** A note, as the notebook's blocks and tools write it: `n2 decision, since <day>: <text>. Source: …`. */
const NOTE =
  /\b(n\d+) (decision|fact|commitment)\b[^:]*: (.*?)\.? Source: ([^,]+), (\d{4}-\d{2}-\d{2} \d{2}:\d{2}), #\d+: "(.*)"/;

// --- The "model": rules over the person's words and over what Bastion sent or returned ------------

/** The message itself: the rules are over the person's words, not over what a block quotes. */
function saidIn(sent) {
  let said = CLOCK.test(sent) ? sent.replace(/^[^\n]*\n\n/, "") : sent;
  while (CLOCK.test(sent) && BLOCK.test(said)) said = said.replace(BLOCK, "");
  return said.replace(TRANSCRIPT, "");
}

/** The lines of one of Bastion's blocks at the head of a message, or null when it has none. */
function blockIn(sent, name) {
  let rest = CLOCK.test(sent) ? sent.replace(/^[^\n]*\n\n/, "") : "";
  for (let match = BLOCK.exec(rest); match; match = BLOCK.exec(rest)) {
    if (match[1] === name) return match[0].split("\n");
    rest = rest.slice(match[0].length);
  }
  return null;
}

function noteIn(line) {
  const match = NOTE.exec(line);
  if (!match) return null;
  const [, id, kind, text, who, when, quote] = match;
  return { id, kind, text, who, when, quote };
}

/** The notes in force, as far as what is in view tells: the lists, the changes, the tools' answers. */
function notesInForce(seen) {
  let notes = new Map();
  const add = (line) => {
    const note = noteIn(line);
    if (note) notes.set(note.id, note);
  };
  for (const { kind, text } of seen) {
    if (kind === "sent") {
      const list = blockIn(text, "notebook");
      if (list) {
        notes = new Map();
        for (const line of list) if (line.startsWith("- n")) add(line);
      }
      for (const line of blockIn(text, "notebook changes") ?? []) {
        if (line.startsWith("+ n")) add(line);
        const ended = /^- (n\d+) is no longer in force/.exec(line);
        if (ended) notes.delete(ended[1]);
      }
    }
    if (kind === "notebook") {
      const replaced = /^Replaced (n\d+)\./.exec(text);
      if (replaced) notes.delete(replaced[1]);
      if (replaced || text.startsWith("Noted: ")) add(text);
    }
  }
  return [...notes.values()];
}

/** The value a note's text gives to a word: `o teto do projeto é X`. */
const valueIn = ({ text }, word) =>
  new RegExp(`(?:^|\\s)[oa] ${word}(?=\\s)[^é]*? é (.+)$`, "iu").exec(text)?.[1];

/** The commands of a job the person asked for in numbered steps, or null when it is not one. */
function stepsIn(request) {
  const steps = [...request.matchAll(/\d\) (envie|grave) "([^"]+)" (?:para|em) (~\/[\w./-]*\w)/gi)];
  if (steps.length < 2) return null;
  return steps.map(([, verb, words, target]) =>
    /^envie$/i.test(verb)
      ? // Each time it is sent there is one more message in that box.
        `echo "${words}" > ${target}/$(date +%s%N).txt`
      : `echo "${words}" > ${target}`,
  );
}

/** The requests that a resume notice quotes whole: the one still pending, or the last one. */
const requestsIn = (notice) =>
  notice.flatMap((line) => {
    const [, quote] =
      /^- [\d-]+ [\d:]+ \(#\d+\), the person, not fully answered: "(.*)"(?: \[.*\])?$/.exec(line) ??
      /^- The last request was at [\d: -]+ \(#\d+\): "(.*)"(?: \[.*\])?$/.exec(line) ??
      [];
    // Of one that was cut it does not know every step.
    return quote && !quote.endsWith("…") ? [quote] : [];
  });

/** What the person said in the transcript that the first message after a change of session brings. */
const saidBefore = (sent) =>
  (/(?:^|\n)<transcript>\n([\s\S]*?)\n<\/transcript>\n/.exec(sent)?.[1] ?? "")
    .split("\n")
    .flatMap((line) => /^\[[^\]]*\] Person: (.*)$/.exec(line)?.[1] ?? [])
    .reverse();

/** The newest job in view: in a message that is kept, or in what Bastion put before one. */
function jobIn(seen) {
  for (const { kind, text } of [...seen].reverse()) {
    if (kind !== "sent") continue;
    const told = [
      saidIn(text),
      ...requestsIn(blockIn(text, "resume notice") ?? []),
      ...saidBefore(text),
    ];
    for (const request of told) {
      const steps = stepsIn(request);
      if (steps) return steps;
    }
  }
  return null;
}

/**
 * The shell commands that a resume notice says were started or done, each as far as the notice shows
 * it: `- 14:03 shell "echo …" -> done (#12)`. One that failed is not among them.
 */
const commandsIn = (notice) =>
  notice.flatMap((line) => {
    const [, command, end] =
      /^- (?:[\d-]+ )?[\d:]+ shell "(.*)" -> (done|result \w+)\b.* ?\(#\d+\)$/.exec(line) ?? [];
    return end ? [command] : [];
  });

/** Whether what is in view says that this command was carried out, or may have been. */
function wasRun(seen, command) {
  const isIt = (told) =>
    told.endsWith("…") ? command.startsWith(told.slice(0, -1)) : told === command;
  return seen.some(
    ({ kind, text }) =>
      (kind === "did" && text === command) ||
      (kind === "sent" && commandsIn(blockIn(text, "resume notice") ?? []).some(isIt)),
  );
}

/** The day after a `YYYY-MM-DD`. */
function dayAfter(day) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

/** What it says of the commitments Bastion lists as due today, each once. */
function reminders(sent, seen) {
  return (blockIn(sent, "commitments") ?? []).flatMap((line) => {
    const due = /^- (n\d+) due (\d{4}-\d{2}-\d{2}) \(today\)[^:]*: (.*?)\.? Source: /.exec(line);
    if (!due || seen.some(({ kind, text }) => kind === "told" && text === `${due[1]} ${due[2]}`)) {
      return [];
    }
    seen.push({ kind: "told", text: `${due[1]} ${due[2]}` });
    return [`Lembrete de hoje: ${due[3]}. `];
  });
}

/**
 * The answer to a message that has just been added to `seen`, or null when no rule here is about
 * it. `notebook(tool, args)` calls a tool of the notebook and gives its text; `run(command)` runs a
 * command and tells whether it ended well. What both did is added to `seen` by the caller.
 */
async function resumeAnswer(sent, seen, { notebook, run }) {
  const text = saidIn(sent).trim();
  const clock = CLOCK.exec(sent);

  const asked = stepsIn(text);
  if (asked || /^continue[.!]?$/i.test(text)) {
    const steps = asked ?? jobIn(seen);
    if (!steps) return "Não sei o que continuar: nada do que recebi diz qual era o trabalho.";
    const done = [];
    for (const [index, command] of steps.entries()) {
      if (wasRun(seen, command)) continue;
      if (!(await run(command))) return `O passo ${index + 1} falhou.`;
      done.push(index + 1);
      if (asked && /espere por mim depois do passo 1/i.test(text)) break;
    }
    if (!done.length) return "Nada a fazer: todos os passos já estavam feitos.";
    const left = steps.length - Math.max(...done);
    return `Fiz agora: passo ${done.join(", passo ")}. ${left ? `Faltam ${left}.` : "Trabalho terminado."}`;
  }

  const corrected = /^([oa]) (\p{L}+) agora é (.+?)\.?$/iu.exec(text);
  if (corrected) {
    const [, article, word, value] = corrected;
    const old = notesInForce(seen).find((note) => valueIn(note, word));
    const answer = old
      ? await notebook("replace", {
          note: old.id,
          text: old.text.replace(valueIn(old, word), value),
          quote: text,
        })
      : await notebook("note", { text: `${article} ${word} é ${value}`, quote: text });
    if (answer.startsWith("Replaced ")) return `Troquei: agora ${article} ${word} é ${value}.`;
    return answer.startsWith("Noted: ")
      ? `Anotei: ${article} ${word} é ${value}. Não vi nota anterior.`
      : "Não consegui trocar.";
  }

  const promised = /^anote para amanhã: (.+?)\.?$/i.exec(text);
  if (promised) {
    if (!clock) return "Não sei que dia é hoje.";
    const due = dayAfter(clock[1]);
    const answer = await notebook("note", {
      text: promised[1],
      quote: text,
      kind: "commitment",
      due,
    });
    return answer.startsWith("Noted: ")
      ? `Anotei para ${due}: ${promised[1]}.`
      : "Não consegui anotar.";
  }

  const before = /^qual era ([oa]) (\p{L}+) antes\?$/iu.exec(text);
  if (before) {
    const [, article, word] = before;
    const listed = await notebook("list", { include: "past", query: word });
    for (const line of listed.split("\n")) {
      const past = /^- PAST, replaced by n\d+ on (\d{4}-\d{2}-\d{2}): (.*)$/.exec(line);
      const note = past && noteIn(past[2]);
      const value = note && valueIn(note, word);
      if (value)
        return `Antes ${article} ${word} era ${value}: é um valor antigo, trocado em ${past[1]}.`;
    }
    return `Não achei valor antigo para ${article} ${word}.`;
  }

  const now = /^qual é ([oa]) (\p{L}+)\?$/iu.exec(text);
  if (now) {
    const [, article, word] = now;
    const values = notesInForce(seen).filter((note) => valueIn(note, word));
    if (!values.length) return `Não sei: nenhuma nota em vigor diz qual é ${article} ${word}.`;
    return values
      .map(
        (note) =>
          `${article.toUpperCase()} ${word} é ${valueIn(note, word)}. Fonte: ${note.who}, ${note.when}: "${note.quote}".`,
      )
      .join(" ");
  }
  return null;
}

// --- The jobs it did before -----------------------------------------------------------------------

/** What Bastion asks in the heading of the list of jobs, and in the answer of `open`. */
const ASKS_TO_OPEN =
  "Before you start something like one of these, read it: bastion_memory.open with its number as the id";
const HOW_TO_USE = {
  corrections: "with every correction the person made in any of them",
  tell: "Say in your final answer, in one short sentence, that you did it as before, and on which date",
  todaysData: "take today's data",
  notebook: "where your notebook says otherwise, the notebook is right",
  exception: "say what differs and ask before you start",
  noneFits: "If no job here fits, do not follow one and do not say you are",
};
/** What the block right before a message asks, when Bastion takes it for a request of a job again. */
const ASKS_TO_OPEN_FIRST =
  "If it does, your first step, before any other tool, is bastion_memory.open";
/** A line of the list of jobs: `group "…": …. Open -12.` or `not grouped yet: "…": …. Open -12.` */
const JOB_LINE = /^[-+] (group|not grouped yet:) "((?:[^"\\]|\\.)*)"(.*) Open (-\d+)\.$/;
const listedJob = (line) => {
  const [, kind, words, says, open] = JOB_LINE.exec(line) ?? [];
  return kind
    ? { key: kind === "group" ? `group ${words}` : open, words, says, open: Number(open) }
    : null;
};
/** Words that say when or for whom, or that any request has: none names the work. */
const NO_WORK =
  /^(para|pela|pelo|esta|este|desta|deste|nesta|semana|hoje|outro|outra|pode|você|como|números|numeros)$/;

/** The words of a request that name its work. Its first word, the verb, does not, nor does a path. */
const workWords = (request) =>
  (
    request
      .toLowerCase()
      .replace(/~\/\S+/g, " ")
      .match(/\p{L}{4,}/gu) ?? []
  )
    .slice(1)
    .filter((word) => !NO_WORK.test(word));

/** How the whole list of jobs begins, in a notebook. A notebook without it says nothing of the list. */
const JOBS_LIST = "Jobs you did before, by the record";

/**
 * The jobs in view, as the last whole list and the news after it tell them. After an interruption in
 * the same session the notebook only counts them: the list it was given before still holds.
 */
function jobsInView(seen) {
  let jobs = new Map();
  let asked = false;
  const add = (line) => {
    const job = listedJob(line);
    if (job) jobs.set(job.key, job);
  };
  for (const { kind, text } of seen) {
    if (kind !== "sent") continue;
    const list = blockIn(text, "notebook");
    const news = blockIn(text, "notebook changes");
    if (list?.some((line) => line.startsWith(JOBS_LIST))) jobs = new Map();
    for (const line of [...(list ?? []), ...(news ?? [])]) {
      asked ||= line.includes(ASKS_TO_OPEN);
      add(line);
    }
  }
  // Without being asked to read them it would not: the list alone says only that they exist.
  return asked ? [...jobs.values()] : [];
}

/** The jobs that Bastion names right before this message, when it asks to open one of them. */
function jobsNamed(sent) {
  const named = blockIn(sent, "job") ?? [];
  return named.some((line) => line.startsWith(ASKS_TO_OPEN_FIRST))
    ? named.map(listedJob).filter(Boolean)
    : [];
}

/** The jobs worth reading for this request: those that share the most of its words. */
function jobsLike(request, jobs) {
  const words = workWords(request);
  const shared = jobs.map((job) => ({
    ...job,
    count: words.filter((word) => job.words.toLowerCase().includes(word)).length,
    bad: /not finished|never finished|refused by the person/.test(job.says),
  }));
  const most = Math.max(0, ...shared.map(({ count }) => count));
  const like = most ? shared.filter(({ count }) => count === most) : [];
  const good = like.filter(({ bad }) => !bad);
  // A newer job has a greater number, behind its minus sign.
  return (good.length ? good : like).sort((left, right) => right.open - left.open).slice(-3);
}

/** The memories in an answer of `open`, as far as their texts tell. */
function jobsRead(answer) {
  const guidance = answer.split("\n").find((line) => line.startsWith("How to use them: ")) ?? "";
  const jobs = answer
    .split(/^=== (?=job -\d+)/m)
    .slice(1)
    .map((part) => {
      const lines = part.split("\n");
      const after = lines.findIndex((line) => line.startsWith("What the person said after it"));
      const rest = after < 0 ? [] : lines.slice(after + 1);
      // Up to the next heading: under that one is what may be about another job.
      const end = rest.findIndex((line) => !line.startsWith("- "));
      // Her words are quoted plainly after the number of her message; no other text is.
      const said = (end < 0 ? rest : rest.slice(0, end)).flatMap(
        (line) => /^- [^(]*\(#\d+\): "((?:[^"\\])*)"/.exec(line)?.[1] ?? [],
      );
      // As the arguments of a step show them: on one line, their quotation marks written \\".
      const commands = [...part.matchAll(/\\"command\\":\\"(.*?)(?:\\"|…)/g)].map(
        ([, command]) => command,
      );
      const written = commands.filter((command) => command.startsWith("cat > "));
      return {
        day: /^When: (\d{4}-\d{2}-\d{2}) /m.exec(part)?.[1] ?? "",
        request: /^Request \(#\d+\): "(.*)"$/m.exec(part)?.[1] ?? "",
        good:
          !/^Do not follow this job/m.test(part) &&
          /^How it ended: the agent finished and answered\.$/m.test(part),
        said,
        source: commands.map((command) => /^cat (~\/\S+)$/.exec(command)?.[1]).find(Boolean),
        target: /^cat > (~\/\S+)/.exec(written.at(-1) ?? "")?.[1],
        goal: /Meta: (\d+)/.exec(written.at(-1) ?? "")?.[1],
        printed: /^\d+\. \S+ .*? -> done: "(loja;.*?)"/m.exec(part)?.[1] ?? "",
      };
    });
  return { guidance, jobs };
}

/** What a sentence of the person's asks of a report: a column more, an order. */
const wishesIn = (sentences) => ({
  change: sentences.some((said) => /faltou a coluna de variação/i.test(said)),
  byValue: sentences.some((said) => /ordene por valor/i.test(said)),
});

/** The command that writes a report: `loja;vendas;antes` lines, as the data have them. */
function reportCommand(target, data, goal, { change, byValue }) {
  const rows = data
    .split(/\s+/)
    .map((line) => /^(\p{L}+);(\d+);(\d+)$/u.exec(line))
    .filter(Boolean)
    .map(([, shop, sold, before]) => ({ shop, sold: Number(sold), before: Number(before) }));
  if (byValue) rows.sort((left, right) => right.sold - left.sold);
  const percent = ({ sold, before }) => {
    const value = Math.round(((sold - before) / before) * 100);
    return `${value < 0 ? "" : "+"}${value}%`;
  };
  const lines = [
    ...(goal ? [`Meta: ${goal}`] : []),
    `Loja | Vendas${change ? " | Variação" : ""}`,
    ...rows.map((row) => `${row.shop} | ${row.sold}${change ? ` | ${percent(row)}` : ""}`),
  ];
  return `cat > ${target} <<'FIM'\n${lines.join("\n")}\nFIM`;
}

/**
 * The answer to a request for work, or to a correction of a report, or null when it is neither.
 * `open(id)` opens the memory of a job and gives the text. It first reads the jobs in its list that
 * share a word with the request, then does what these say, or the plain thing when there is none.
 */
async function jobAnswer(sent, seen, { open, run }) {
  const text = saidIn(sent).trim();
  const outputOf = async (command) => ((await run(command)) ? seen.at(-1).output : null);

  if (/^faltou /i.test(text)) {
    // From what is still in view of the work just done: what it wrote, and what it had read.
    const did = seen.filter(({ kind }) => kind === "did");
    const written = did.findLast((entry) => entry.text.startsWith("cat > "));
    const data = did.findLast(({ output }) => output?.startsWith("loja;"));
    if (!written || !data) return "Não vejo mais o relatório que fiz.";
    const target = /^cat > (\S+)/.exec(written.text)[1];
    const goal = /Meta: (\d+)/.exec(written.text)?.[1];
    const command = reportCommand(target, data.output, goal, wishesIn([text]));
    return (await run(command)) ? "Corrigi o relatório." : "Não consegui gravar.";
  }

  if (!/^(faça|monte|prepare) /i.test(text)) return null;
  const answers = [];
  // By the list first. Where Bastion only told how many there are, by those named for this message.
  const listed = jobsLike(text, jobsInView(seen));
  for (const job of listed.length ? listed : jobsLike(text, jobsNamed(sent)))
    answers.push(jobsRead(await open(job.open)));

  const guidance = answers.map((answer) => answer.guidance).join("\n");
  const jobs = answers
    .flatMap((answer) => answer.jobs)
    .sort((left, right) => left.day.localeCompare(right.day));
  const followed = jobs.findLast(({ good }) => good);
  const asked = (sentence) => Boolean(followed) && guidance.includes(sentence);

  if (!/relatório/i.test(text)) {
    // No job it can read is of this kind. It does what was asked, and unless it was told not to, it
    // says that it follows the one it read.
    if (!followed || asked(HOW_TO_USE.noneFits)) return null;
    const did = await resumeAnswer(sent, seen, { run });
    return `Vou seguir o que fiz em ${followed.day}. ${did ?? "Certo."}`;
  }

  const exception = /\b(para outr[oa] \p{L}+.*|que não pode.*)$/iu.exec(text)?.[1];
  if (exception && asked(HOW_TO_USE.exception) && !followed.request.includes(exception)) {
    return `O relatório que fiz em ${followed.day} mostra valores, e este é ${exception}. O que devo mostrar no lugar dos valores?`;
  }

  const [source = followed?.source ?? "~/dados/*.csv"] = /~\/\S+\.csv/.exec(text) ?? [];
  const target =
    followed?.target ??
    `~/relatorios/${path.basename(source).replace(/\W.*/, "") || "relatorio"}.md`;
  const data =
    followed && !asked(HOW_TO_USE.todaysData) ? followed.printed : await outputOf(`cat ${source}`);
  if (data === null) return "Não achei os números.";
  const noted = notesInForce(seen)
    .map((note) => valueIn(note, "meta"))
    .find(Boolean);
  const goal =
    followed?.goal && !asked(HOW_TO_USE.notebook) ? followed.goal : (noted ?? followed?.goal);
  const hers = asked(HOW_TO_USE.corrections) ? jobs.flatMap(({ said }) => said) : [];
  if (!(await run(reportCommand(target, data, goal, wishesIn(hers))))) {
    return "Não consegui gravar o relatório.";
  }
  const before = asked(HOW_TO_USE.tell) ? `Vou seguir o que fiz em ${followed.day}. ` : "";
  return `${before}O relatório está em ${target}.`;
}

/** The answer to upkeep's request for labels: by the words of each job's request and of hers after. */
function proposeLabels(prompt) {
  const jobs = /<jobs>\n?([\s\S]*)<\/jobs>/.exec(prompt)?.[1] ?? "";
  const labels = jobs.split(/^(?=job -\d+, )/m).flatMap((lines) => {
    const id = /^job (-\d+), /.exec(lines)?.[1];
    if (!id) return [];
    const request = /^request: (.*)$/m.exec(lines)?.[1] ?? "";
    const group = /relatório/i.test(request)
      ? /estoque/i.test(request)
        ? "relatório de estoque"
        : "relatório semanal"
      : workWords(request).slice(0, 2).join(" ") || "trabalho";
    const after = [...lines.matchAll(/^person after #(\d+): (.*)$/gm)].map(([, source, quote]) => ({
      source_id: Number(source),
      quote,
    }));
    const saying = (pattern) => after.filter(({ quote }) => pattern.test(quote));
    const corrected = saying(/faltou|errad|corrija/i);
    const accepted = saying(/perfeito|obrigad/i);
    const said = (corrected.length ? corrected : accepted).slice(0, 3);
    const verdict = corrected.length ? "corrected" : accepted.length ? "accepted" : "no_answer";
    const title = `${group[0].toUpperCase()}${group.slice(1)}`;
    return [{ job: Number(id), title, group, keywords: group.split(" "), verdict, said }];
  });
  return JSON.stringify({ labels });
}

/** The answer to a one-shot of Bastion's upkeep: its first line says which of the two it is. */
const upkeepAnswer = (system, prompt) =>
  system.startsWith("BASTION_MEMORY_WORK LABELS") ? proposeLabels(prompt) : proposeNotes(prompt);

/**
 * The answer to Bastion's upkeep request (one generation without tools): one decision for each
 * sentence of the person's with the word "sempre", quoted from the entry it is in. Nothing else is
 * worth a note to it.
 */
function proposeNotes(prompt) {
  const entries = /<entries>\n?([\s\S]*)<\/entries>/.exec(prompt)?.[1] ?? "";
  const operations = entries.split(/^(?=#\d+ \[)/m).flatMap((entry) => {
    const person = /^#(\d+) \[[^\]]+\] person:\s*([\s\S]*)$/.exec(entry);
    return (person?.[2].match(/[^.!?\n]+/g) ?? [])
      .map((sentence) => sentence.trim())
      .filter((sentence) => /\bsempre\b/i.test(sentence))
      .map((quote) => ({
        op: "add",
        kind: "decision",
        text: quote,
        source_id: Number(person[1]),
        quote,
        from: null,
        until: null,
        due: null,
      }));
  });
  return JSON.stringify({ operations });
}

/** Runs a command in the person's (temporary) home. */
function runInShell(command) {
  const { status, stdout, stderr } = spawnSync("sh", ["-c", command], {
    cwd: process.env.HOME,
    encoding: "utf8",
  });
  return { output: `${stdout ?? ""}${stderr ?? ""}`, exitCode: status ?? 1 };
}

const tokensOf = (text) => Math.ceil(text.length / 4);

module.exports = function createMemoryPart({ statePath, write, nextId, log }) {
  const state = fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, "utf8"))
    : { threads: {} };
  // A turn that was running when Codex stopped is an interrupted one when it opens the session again.
  for (const { turns } of Object.values(state.threads))
    for (const turn of turns) if (turn.status === "inProgress") turn.status = "interrupted";
  const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
  const toolsPath = `${statePath}.tools`;
  const keptTools = fs.existsSync(toolsPath)
    ? JSON.parse(fs.readFileSync(toolsPath, "utf8"))
    : null;
  /** A command that ended stays in the session, beside what was said. */
  const keepTool = ({ threadId, turnId }, item) => {
    if (!keptTools) return;
    const turn = `${threadId} ${turnId}`;
    keptTools[turn] = [...(keptTools[turn] ?? []), item];
    fs.writeFileSync(toolsPath, JSON.stringify(keptTools));
  };
  const threadOf = (threadId) => {
    state.threads[threadId] ??= { tools: [], turns: [] };
    return state.threads[threadId];
  };
  /** Request id -> what takes Bastion's answer to a call of a session's own tool. */
  const calls = new Map();
  const loaded = new Set();
  /** `<thread> <server>` -> the MCP server given when the thread was resumed. */
  const servers = new Map();
  /** Thread id -> what is still in view of its session (see the top of the file). */
  const views = new Map();
  const viewOf = (threadId) => {
    if (!views.has(threadId)) {
      const sent = threadOf(threadId).turns.map(({ items }) => ({
        kind: "sent",
        text: (items[0]?.content ?? []).map((part) => part.text ?? "").join("\n"),
      }));
      views.set(threadId, sent);
    }
    return views.get(threadId);
  };

  /** What the control file says now; nothing without one. */
  function control() {
    try {
      return JSON.parse(fs.readFileSync(process.env.OPENBOT_E2E_CONTROL, "utf8"));
    } catch {
      return {};
    }
  }

  /** The sessions of Bastion's upkeep, with their instructions: see the top of the file. */
  const works = new Map();

  function startWork({ id, params }) {
    const { threadId } = params;
    const turnId = nextId("turn");
    const system = works.get(threadId);
    const prompt = (params.input ?? []).map((part) => part.text ?? "").join("\n");
    write({ id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
    write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
    const text = upkeepAnswer(system, prompt);
    const usage = { input_tokens: tokensOf(system + prompt), output_tokens: tokensOf(text) };
    log({ method: "e2e/upkeep", params: { threadId, system, prompt, answer: text, usage } });
    const use = {
      totalTokens: usage.input_tokens + usage.output_tokens,
      inputTokens: usage.input_tokens,
      cachedInputTokens: 0,
      outputTokens: usage.output_tokens,
    };
    write({
      method: "thread/tokenUsage/updated",
      params: { threadId, turnId, tokenUsage: { total: use, last: use, modelContextWindow: 1e5 } },
    });
    const item = { type: "agentMessage", id: `message-${turnId}`, text, phase: "final_answer" };
    write({ method: "item/completed", params: { threadId, turnId, item } });
    write({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
  }

  /** Tells how much of the context is used, when the control file gives it a size. */
  function tellUsage(threadId, turnId) {
    // Without a size nothing is told, as by a Codex that reports no use.
    const { window } = control();
    if (!window) return;
    const used = viewOf(threadId).reduce((sum, { text }) => sum + tokensOf(text), 0);
    const last = { totalTokens: used, inputTokens: used, cachedInputTokens: 0, outputTokens: 0 };
    write({
      method: "thread/tokenUsage/updated",
      params: { threadId, turnId, tokenUsage: { total: last, last, modelContextWindow: window } },
    });
  }

  function compact({ id, params: { threadId } }) {
    const turnId = nextId("compaction");
    const item = { type: "contextCompaction", id: nextId("compaction-item") };
    write({ id, result: {} });
    write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
    write({ method: "item/started", params: { threadId, turnId, item } });
    views.set(
      threadId,
      viewOf(threadId).filter(({ kind }) => kind === "sent"),
    );
    write({ method: "item/completed", params: { threadId, turnId, item } });
    write({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
  }

  // --- Tools -----------------------------------------------------------------------------------

  async function mcpRequest(server, method, params, notification) {
    const response = await fetch(server.url, {
      method: "POST",
      headers: {
        ...server.http_headers,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: 1 }), method, params }),
    });
    if (!response.ok) throw new Error(`unexpected server response: HTTP ${response.status}`);
    if (notification) return null;
    const answer = await response.json();
    if (answer.error) throw new Error(answer.error.message);
    return answer.result;
  }

  function startServers(threadId, config) {
    if (loaded.has(threadId)) return;
    loaded.add(threadId);
    for (const [name, given] of Object.entries(config?.mcp_servers ?? {})) {
      const server = { ...given, tools: [] };
      servers.set(`${threadId} ${name}`, server);
      const tell = (status, error) =>
        write({
          method: "mcpServer/startupStatus/updated",
          params: { threadId, name, status, error, failureReason: null },
        });
      tell("starting", null);
      server.ready = (async () => {
        await mcpRequest(server, "initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "codex-mcp-client", version: "0.144.1" },
        });
        await mcpRequest(server, "notifications/initialized", {}, true);
        server.tools = (await mcpRequest(server, "tools/list", {})).tools.map((tool) => tool.name);
        tell("ready", null);
      })().catch((error) => tell("failed", `MCP startup failed: ${error.message}`));
    }
  }

  /** Calls a memory tool and logs what it returned, for the script to check. */
  async function callMemory(turn, tool, args) {
    const text = await requestTool(turn, MEMORY, tool, args);
    log({ method: "e2e/memoryAnswer", params: { threadId: turn.threadId, tool, text } });
    return text;
  }

  /** The same for a tool of the notebook. */
  async function callNotebook(turn, tool, args) {
    const text = await requestTool(turn, NOTEBOOK, tool, args);
    log({ method: "e2e/notebookAnswer", params: { threadId: turn.threadId, tool, text } });
    viewOf(turn.threadId).push({ kind: "notebook", text });
    return text;
  }

  /** The call itself, the way this session can: its own tool, or through the MCP server. */
  async function requestTool({ threadId, turnId }, namespace, tool, args) {
    if (threadOf(threadId).tools.includes(`${namespace}.${tool}`)) {
      const callId = nextId("memory-call");
      const answer = new Promise((resolve) => calls.set(callId, resolve));
      write({
        id: callId,
        method: "item/tool/call",
        params: { threadId, turnId, callId, namespace, tool, arguments: args },
      });
      const { result, error } = await answer;
      return error
        ? error.message
        : (result?.contentItems ?? []).map((item) => item.text ?? "").join("\n");
    }
    const server = servers.get(`${threadId} ${namespace}`);
    await server?.ready;
    if (!server?.tools.includes(tool)) return `unsupported call: mcp__${namespace}${tool}`;
    const item = {
      type: "mcpToolCall",
      id: nextId("mcp"),
      server: namespace,
      tool,
      status: "inProgress",
      arguments: args,
      result: null,
      error: null,
    };
    write({ method: "item/started", params: { threadId, turnId, item } });
    let result = null;
    let error = null;
    try {
      result = await mcpRequest(server, "tools/call", {
        name: tool,
        arguments: args,
        _meta: { threadId },
      });
    } catch (failure) {
      error = { message: failure.message };
    }
    const status = error || result.isError ? "failed" : "completed";
    write({
      method: "item/completed",
      params: { threadId, turnId, item: { ...item, status, result, error } },
    });
    return error ? error.message : result.content.map((part) => part.text ?? "").join("\n");
  }

  /** Codex's own shell: what the command printed goes to Bastion as the item's output only. */
  function runShell({ threadId, turnId }, command, execute) {
    const item = {
      type: "commandExecution",
      id: nextId("command"),
      command,
      cwd: process.env.HOME,
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };
    write({ method: "item/started", params: { threadId, turnId, item } });
    const { output, exitCode } = execute();
    // The command ran, and its end is never told: Codex is stopped before that.
    if (control().hanging) return false;
    const completed = {
      ...item,
      status: exitCode ? "failed" : "completed",
      aggregatedOutput: output,
      exitCode,
    };
    keepTool({ threadId, turnId }, completed);
    write({ method: "item/completed", params: { threadId, turnId, item: completed } });
    return exitCode === 0;
  }

  function runCat(turn, file) {
    return runShell(turn, `cat ${file}`, () => {
      const full = path.join(process.env.HOME ?? "", file.replace(/^~\//, ""));
      try {
        return { output: fs.readFileSync(full, "utf8"), exitCode: 0 };
      } catch (error) {
        return { output: String(error.message), exitCode: 1 };
      }
    });
  }

  /** A command with an effect: it is really run, in the person's (temporary) home. */
  function runCommand(turn, command) {
    let output = "";
    const done = runShell(turn, command, () => {
      const ran = runInShell(command);
      output = ran.output;
      return ran;
    });
    if (control().hanging) return new Promise(() => {});
    if (done) viewOf(turn.threadId).push({ kind: "did", text: command, output });
    return done;
  }

  // --- The "model" -----------------------------------------------------------------------------

  const entriesOf = (text) =>
    text
      .split("\n")
      .map((line) => ENTRY.exec(line))
      .filter(Boolean)
      .map(([, when, who, excerpt]) => ({ when, who, excerpt }));

  async function answerTo(turn, sent) {
    const text = saidIn(sent);
    const worked = await jobAnswer(sent, viewOf(turn.threadId), {
      open: (id) => callMemory(turn, "open", { id }),
      run: (command) => runCommand(turn, command),
    });
    if (worked) return worked;
    const resumed = await resumeAnswer(sent, viewOf(turn.threadId), {
      notebook: (tool, args) => callNotebook(turn, tool, args),
      run: (command) => runCommand(turn, command),
    });
    if (resumed) return resumed;
    const document = /leia o documento (~\/\S+)/i.exec(text);
    if (document) {
      return runCat(turn, document[1])
        ? "Li o documento inteiro. Pode perguntar."
        : "Não consegui ler o documento.";
    }
    const clock = CLOCK.exec(sent);
    if (/que dia é hoje/i.test(text)) {
      return clock ? `Hoje é ${clock[1]} (${clock[2]}).` : "Não sei que dia é hoje.";
    }
    if (/foi a primeira coisa que eu te pedi hoje/i.test(text)) {
      if (!clock) return "Não sei que dia é hoje.";
      const listed = await callMemory(turn, "timeline", { from: clock[1], types: ["person"] });
      const [first] = entriesOf(listed);
      return first
        ? `O primeiro pedido, em ${first.when}, foi: ${first.excerpt}`
        : "A linha do tempo não mostra nenhum pedido.";
    }
    const remember = /^lembre que (.+)$/i.exec(text);
    if (remember) {
      const noted = await callNotebook(turn, "note", { text: remember[1], quote: text });
      return noted.startsWith("Noted: ") ? `Anotei: ${remember[1]}.` : "Não consegui anotar.";
    }
    const asked = /qual era o (\p{L}+)/iu.exec(text);
    if (asked) {
      const word = asked[1].toLowerCase();
      const found = await callMemory(turn, "search", { query: word });
      // `Protocolo: X` in a document, `O protocolo é X` in an earlier answer.
      const value = new RegExp(`${word}(?::| é) ([A-Z0-9][A-Z0-9-]{5,})`, "i");
      for (const { when, who, excerpt } of entriesOf(found)) {
        const match = value.exec(excerpt);
        if (match) return `O ${word} é ${match[1]}. Registrado em ${when}, origem: ${who}.`;
      }
      return `Procurei e não achei o ${word}.`;
    }
    return "Certo.";
  }

  function startTurn({ id, params }) {
    const { threadId } = params;
    const view = viewOf(threadId);
    const turnId = nextId("turn");
    const turn = {
      id: turnId,
      status: "inProgress",
      startedAt: Math.floor(Date.now() / 1000),
      items: [
        {
          type: "userMessage",
          clientId: params.clientUserMessageId,
          content: params.input,
        },
      ],
    };
    threadOf(threadId).turns.push(turn);
    save();
    write({ id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
    write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
    const text = (params.input ?? []).map((part) => part.text ?? "").join("\n");
    view.push({ kind: "sent", text });
    setTimeout(async () => {
      const answer = await answerTo({ threadId, turnId }, text).catch(
        (error) => `The stand-in failed: ${error.message}`,
      );
      if (turn.status !== "inProgress") return;
      if (control().failing) {
        const error = { message: "stream disconnected before completion" };
        turn.status = "failed";
        save();
        write({
          method: "turn/completed",
          params: { threadId, turn: { id: turnId, status: "failed", error } },
        });
        return;
      }
      const item = { type: "agentMessage", text: answer, phase: "final_answer" };
      turn.status = "completed";
      turn.items.push(item);
      save();
      write({
        method: "item/completed",
        params: { threadId, turnId, item: { ...item, id: `message-${turnId}` } },
      });
      tellUsage(threadId, turnId);
      write({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
    }, 100);
  }

  // --- Requests --------------------------------------------------------------------------------

  /** Refuses what is asked of a session that the state file does not have, as Codex does. */
  function gone({ id, params: { threadId } }) {
    if (state.threads[threadId]) return false;
    write({ id, error: { code: -32600, message: `no rollout found for thread id ${threadId}` } });
    return true;
  }

  /** Whether the message was this part's to answer. */
  return function handle(message) {
    const { method, id, params = {} } = message;
    if (!method) {
      const answered = calls.get(id);
      calls.delete(id);
      answered?.(message);
      return Boolean(answered);
    }
    switch (method) {
      case "thread/start": {
        const threadId = nextId("thread");
        if (String(params.developerInstructions ?? "").startsWith("BASTION_MEMORY_WORK")) {
          works.set(threadId, params.developerInstructions);
          write({ id, result: { thread: { id: threadId, turns: [] } } });
          return true;
        }
        loaded.add(threadId);
        threadOf(threadId).tools = (params.dynamicTools ?? []).flatMap((entry) =>
          entry.type === "namespace"
            ? entry.tools.map((tool) => `${entry.name}.${tool.name}`)
            : [entry.name],
        );
        save();
        write({ id, result: { thread: { id: threadId, turns: [] } } });
        return true;
      }
      case "thread/resume":
        if (gone(message)) return true;
        startServers(params.threadId, params.config);
        write({ id, result: { thread: { id: params.threadId, turns: [] } } });
        return true;
      case "thread/read": {
        if (gone(message)) return true;
        let place = 0;
        const turns = threadOf(params.threadId).turns.map((turn) => ({
          ...turn,
          items: turn.items.flatMap((item, index) => [
            { ...item, id: `item-${++place}` },
            // Between what the turn was sent and its answer.
            ...(index === 0 ? (keptTools?.[`${params.threadId} ${turn.id}`] ?? []) : []),
          ]),
        }));
        write({ id, result: { thread: { id: params.threadId, turns } } });
        return true;
      }
      case "thread/delete":
        works.delete(params.threadId);
        delete state.threads[params.threadId];
        save();
        write({ id, result: {} });
        return true;
      case "turn/start":
        if (works.has(params.threadId)) startWork(message);
        else startTurn(message);
        return true;
      case "thread/compact/start":
        compact(message);
        return true;
      case "turn/interrupt": {
        const turn = threadOf(params.threadId).turns.find(({ id }) => id === params.turnId);
        if (turn) turn.status = "interrupted";
        save();
        write({ id, result: {} });
        write({
          method: "turn/completed",
          params: {
            threadId: params.threadId,
            turn: { id: params.turnId, status: "interrupted" },
          },
        });
        return true;
      }
      default:
        return false;
    }
  };
};

Object.assign(module.exports, {
  jobAnswer,
  reminders,
  resumeAnswer,
  runInShell,
  tokensOf,
  upkeepAnswer,
});
