import { parseArguments } from "./options";
import { EXIT, runMemoryPort } from "./run";
import { PortUsageError } from "./script";

// Run by ../memory-port.ts, bundled, on the Node inside the development Electron.

// The programs an agent starts must not take themselves for this one.
delete process.env.ELECTRON_RUN_AS_NODE;
const repository = process.env.BASTION_MEMORY_PORT_REPOSITORY ?? process.cwd();
delete process.env.BASTION_MEMORY_PORT_REPOSITORY;

const stop = new AbortController();
for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => stop.abort());

let exitCode: number = EXIT.failed;
try {
  const options = parseArguments(process.argv.slice(2), repository);
  const run = await runMemoryPort(options, {
    signal: stop.signal,
    say: (line) => console.log(line),
  });
  exitCode = run.exitCode;
  console.log(`Trace: ${options.trace}`);
  if (options.keep) console.log(`Kept: ${run.root}`);
} catch (error) {
  if (error instanceof PortUsageError) {
    console.error(error.message);
    exitCode = EXIT.usage;
  } else console.error(error);
}
// A provider's library may keep a timer alive: the run is over all the same.
process.exit(exitCode);
