import { AgentService } from "../agent-service";

type ServiceArguments = ConstructorParameters<typeof AgentService>;

/**
 * An AgentService whose agents get nothing of their memory record: no tools, no clock line, no
 * paragraph, no "Consulted memory" line. It takes what the constructor takes, and changes the
 * memory mode only.
 *
 * The tests written before those existed build their service here: they assert exact turn texts,
 * instructions and tool lists, so with nothing else changed they prove that mode `off` behaves as
 * Bastion did before. A test about memory uses the constructor, whose default is mode `search`.
 */
export function memoryOffService(...args: ServiceArguments): AgentService {
  const [store, mailbox, browser, prerequisites, requestTimeoutMs, preferred, options] = args;
  return new AgentService(store, mailbox, browser, prerequisites, requestTimeoutMs, preferred, {
    ...options,
    memory: { ...options?.memory, mode: "off" },
  });
}
