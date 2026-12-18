/**
 * A refusal the user (or an agent) can act on: `message` is Vietnamese source text, translated where it is shown;
 * `code` lets the IPC, REST and MCP layers choose the right status without reading the words. In its own module so
 * services that must not load the coordinator can throw it too.
 */
export class CommandError extends Error {
  constructor(
    message: string,
    public code = "invalid",
  ) {
    super(message);
  }
}
