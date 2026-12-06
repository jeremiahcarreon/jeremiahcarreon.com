// The switches for new things on the page. Each new thing that changes a
// page reads its switch from here. Set one to false, and that thing is
// off, without unpicking the rest. Each pull request that adds a thing
// adds its switch to this file, with a line on what it turns on.

export const SWITCHES: Record<string, boolean> = {
  // Build your own: the MCP server's address and a first prompt, under the
  // jobs list on the stage page. Pull request #70.
  buildYourOwn: true,
};

/** Whether a new thing is on. A switch that is not in the file is off. */
export const isOn = (name: string): boolean =>
  Object.hasOwn(SWITCHES, name) && SWITCHES[name];
