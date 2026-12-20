import * as path from "node:path";
import { getAgentDir } from "../shared/agent-dir.ts";

export function getConfigPath(): string {
	return path.join(getAgentDir(), "extensions", "subagent", "config.json");
}
