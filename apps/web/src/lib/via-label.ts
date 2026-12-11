import type { CommandVia } from "@yfp/contracts";

/** How an operation reached the system, as the activity lists show it: "经由 MCP · Claude Code" for external Agents. */
export function viaLabel(via: CommandVia, client: string | null, ui = "界面"): string {
  if (via === "agent") return "Agent";
  if (via === "automation") return "自动化";
  if (via === "mcp") return client ? `经由 MCP · ${client}` : "经由 MCP";
  return ui;
}
