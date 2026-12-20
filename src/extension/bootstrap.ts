import { readFileSync } from "node:fs";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ExtensionEvent, SessionStartEvent, ToolCallEvent, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ExtensionConfig } from "../shared/types.ts";
import { RARE_TOOL_FEATURES, SUBAGENT_TOOL_NAMES } from "../shared/subagent-tool-names.ts";
import { loadedPackageVersion, readInstalledPackageVersion } from "../shared/package-version.ts";
import { commandDescriptions } from "./command-descriptions.ts";
import { getConfigPath } from "./config-path.ts";

type Command = Parameters<ExtensionAPI["registerCommand"]>[1];
type Shortcut = Parameters<ExtensionAPI["registerShortcut"]>[1];
type Listener<E> = (event: E, ctx: ExtensionContext) => unknown;
type Subscribe = (event: ExtensionEvent["type"], handler: Listener<never>) => () => void;

function registrationConfig(): ExtensionConfig {
	try {
		const config = JSON.parse(readFileSync(getConfigPath(), "utf8"));
		return config && typeof config === "object" ? config : {};
	} catch {
		return {};
	}
}

function toolNames(config: ExtensionConfig): Set<string> {
	const disabled = new Set(Array.isArray(config.disabledFeatures) ? config.disabledFeatures : []);
	const names = new Set([...SUBAGENT_TOOL_NAMES, "contact_supervisor", "subagent_launch"]);
	if (disabled.has("workflow-scripts")) names.delete("subagent_workflow");
	for (const [name, feature] of Object.entries(RARE_TOOL_FEATURES)) {
		if (feature === "schedules" ? config.scheduledRuns?.enabled === false : feature && disabled.has(feature)) continue;
		names.add(name);
	}
	return names;
}

export default function bootstrap(pi: ExtensionAPI): void {
	if (process.env.PI_SUBAGENT_CHILD === "1") return;
	const config = registrationConfig();
	const names = toolNames(config);
	const commands = new Map<string, Command>();
	const tools = new Map<string, ToolDefinition>();
	const starts = new Set<Listener<SessionStartEvent>>();
	const calls = new Set<Listener<ToolCallEvent>>();
	let shortcut: Shortcut | undefined;
	let session: [SessionStartEvent, ExtensionContext] | undefined;
	let activation: Promise<void> | undefined;
	let closed = false;

	const start = async () => {
		if (session) for (const handler of starts) await handler(...session);
	};
	pi.on("session_start", async (event, ctx) => {
		session = [event, ctx];
		if (activation) await start();
	});
	pi.on("session_shutdown", () => {
		closed = true;
		session = undefined;
	});

	async function load() {
		if (readInstalledPackageVersion() !== loadedPackageVersion) throw new Error("Restart Pi to load the updated pi-subagents package.");
		const { default: register } = await import("./index.ts");
		if (closed) throw new Error("The Pi session ended before subagents loaded.");
		const runtime: ExtensionAPI = Object.create(pi);
		runtime.registerCommand = (name, command) => { commands.set(name, command); };
		runtime.registerShortcut = (_key, options) => { shortcut = options; };
		runtime.registerTool = (tool) => {
			tools.set(tool.name, tool as ToolDefinition);
			pi.registerTool(tool);
		};
		const subscribe = pi.on.bind(pi) as Subscribe;
		runtime.on = ((event: ExtensionEvent["type"], handler: Listener<never>) => {
			if (event === "session_start") {
				const listener = handler as Listener<SessionStartEvent>;
				starts.add(listener);
				return () => starts.delete(listener);
			}
			if (event === "tool_call") {
				const listener = handler as Listener<ToolCallEvent>;
				calls.add(listener);
				return () => calls.delete(listener);
			}
			return subscribe(event, handler);
		}) as ExtensionAPI["on"];
		register(runtime);
		await start();
	}
	const activate = () => activation ??= load();

	pi.on("tool_call", async (event, ctx) => {
		if (!names.has(event.toolName)) return;
		await activate();
		for (const handler of calls) await handler(event, ctx);
	});

	const parameters = { type: "object", properties: {}, additionalProperties: true } as ToolDefinition["parameters"];
	pi.registerTool({
		name: "subagents_enable",
		label: "Enable subagents",
		description: "Load subagent delegation and management tools. Call before delegating work.",
		exposure: "model-only",
		parameters,
		async execute() {
			await activate();
			return { content: [{ type: "text", text: "Subagents enabled. Use subagent_agents to list agents or subagent to delegate." }], details: {} };
		},
	});
	for (const name of names) {
		pi.registerTool({
			name, label: name, parameters,
			description: "Call subagents_enable to load the full " + name + " tool definition.",
			exposure: name === "subagent_wait" || name === "contact_supervisor" ? "model-only" : "deferred",
			defaultActive: false,
			async execute(id, args, signal, update, ctx) {
				await activate();
				const tool = tools.get(name);
				if (!tool) throw new Error(name + " is disabled.");
				const { validateToolArguments } = await import("@earendil-works/pi-ai");
				const input = tool.prepareArguments ? tool.prepareArguments(args) : args;
				const validated = validateToolArguments(tool, { type: "toolCall", id, name, arguments: input as ToolCall["arguments"] });
				return tool.execute(id, validated, signal, update, ctx);
			},
		});
	}

	if (config.enableSlashCommands === false) return;
	for (const [name, description] of Object.entries(commandDescriptions)) {
		pi.registerCommand(name, {
			description,
			async handler(args, ctx) {
				await activate();
				const command = commands.get(name);
				if (!command) throw new Error("/" + name + " is disabled.");
				await command.handler(args, ctx);
			},
			async getArgumentCompletions(prefix) {
				await activate();
				return commands.get(name)?.getArgumentCompletions?.(prefix) ?? null;
			},
		});
	}
	if (typeof config.foregroundDetachShortcut === "string" && config.foregroundDetachShortcut) {
		pi.registerShortcut(config.foregroundDetachShortcut as Parameters<ExtensionAPI["registerShortcut"]>[0], {
			description: "Detach the active foreground subagent and keep it running in the background",
			async handler(ctx) {
				await activate();
				await shortcut?.handler(ctx);
			},
		});
	}
}
