import type { SubagentSurfaceFeature } from "./disabled-features.ts";

export const RARE_TOOL_FEATURES = {
	subagent_schedule: "schedules",
	subagent_mission: "missions",
	subagent_lane: "lane-management",
	subagent_worktree: "lane-management",
	subagent_agent_edit: "agent-management",
	subagent_refine: "agent-management",
	subagent_watchdog: "watchdog",
	subagent_inspector: "panes",
	subagent_project: "panes",
	subagent_spawn_budget: "spawn-budget-grants",
	subagent_child_command: undefined,
	subagent_dismiss: undefined,
} as const satisfies Record<string, SubagentSurfaceFeature | undefined>;

/** The nine tools a session uses to launch and manage child agents. */
export const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set([
	"subagent",
	"subagent_agents",
	"subagent_status",
	"subagent_steer",
	"subagent_resume",
	"subagent_stop",
	"subagent_wait",
	"subagent_reply",
	"subagent_workflow",
]);

export function isSubagentToolName(name: unknown): boolean {
	return typeof name === "string" && SUBAGENT_TOOL_NAMES.has(name);
}
