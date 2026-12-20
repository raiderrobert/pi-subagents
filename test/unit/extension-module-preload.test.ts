import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import * as path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

type Command = Parameters<ExtensionAPI["registerCommand"]>[1];

it("leaves the runtime unloaded while idle and shares one activation across commands and tools", async (t) => {
	const sourceRoot = `${path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src")}${path.sep}`;
	const loaded = new Set<string>();
	registerHooks({
		load(url, context, nextLoad) {
			if (url.startsWith("file:") && fileURLToPath(url).startsWith(sourceRoot)) loaded.add(fileURLToPath(url));
			return nextLoad(url, context);
		},
	});
	const isLoaded = (suffix: string[]) => [...loaded].some((file) => file.endsWith(`${path.sep}${suffix.join(path.sep)}`));
	const executorLoaded = () => isLoaded(["runs", "foreground", "subagent-executor.ts"]);
	const fleetLoaded = () => isLoaded(["tui", "fleet.ts"]);

	// A top-level session; this test may itself run inside a subagent child.
	delete process.env.PI_SUBAGENT_CHILD;
	const { default: registerSubagentExtension } = await import("../../index.ts");
	const { createEventBus } = await import("@earendil-works/pi-coding-agent");
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const tools = new Map<string, ToolDefinition>();
	const commands = new Map<string, Command>();
	const notices: string[] = [];
	let registrations = 0;
	const pi = new Proxy({
		registerTool(tool: ToolDefinition) {
			if (tool.name === "subagent") registrations++;
			tools.set(tool.name, tool);
		},
		registerCommand(name: string, options: Command) { commands.set(name, options); },
		events: createEventBus(),
		on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
			handlers.set(name, [...(handlers.get(name) ?? []), handler]);
		},
	}, { get: (target, property) => property in target ? target[property as keyof typeof target] : () => undefined });
	const ctx = {
		cwd: process.cwd(), isIdle() { return false; }, hasUI: false, model: undefined,
		ui: { notify(message: string) { notices.push(message); }, setWidget() {}, theme: { fg: (_name: string, text: string) => text, bg: (_name: string, text: string) => text, bold: (text: string) => text } },
		sessionManager: { getSessionId: () => "preload-session", getSessionFile: () => null, getEntries: () => [], buildContextEntries: () => [] },
		modelRegistry: { getAvailable: () => [] },
	};

	t.mock.timers.enable({ apis: ["setTimeout"] });
	registerSubagentExtension(pi as never);
	for (const handler of handlers.get("session_start") ?? []) await handler({ reason: "startup" }, ctx);
	assert.equal(executorLoaded(), false, "session_start must not load the executor on Pi's startup path");
	assert.equal(fleetLoaded(), false, "session_start must not load Fleet on Pi's startup path");

	t.mock.timers.tick(65_000);
	assert.equal(executorLoaded(), false);
	assert.equal(fleetLoaded(), false);
	assert.equal(isLoaded(["extension", "index.ts"]), false);
	assert.equal(isLoaded(["extension", "core-tools.ts"]), false);
	assert.equal(isLoaded(["extension", "config.ts"]), false);
	assert.ok(tools.has("subagents_enable"));
	assert.ok(commands.has("subagents"));
	const before = registrations;
	const enable = () => tools.get("subagents_enable")!.execute("enable", {}, undefined, undefined, ctx as never);
	const stale = tools.get("subagent_reply")!;
	const guide = commands.get("subagents-guide")!;
	await Promise.all([guide.handler("too many", ctx as never), enable(), enable()]);
	assert.ok(notices.includes("Usage: /subagents-guide [topic]"));
	assert.ok((await guide.getArgumentCompletions?.(""))?.length);
	await assert.rejects(stale.execute("invalid", {}, undefined, undefined, ctx as never), /replyTo/);
	assert.equal(isLoaded(["extension", "index.ts"]), true);
	assert.equal(isLoaded(["extension", "core-tools.ts"]), true);
	assert.equal(registrations, before + 1);
	await enable();
	assert.equal(registrations, before + 1);

	for (const handler of handlers.get("session_shutdown") ?? []) await handler({ reason: "quit" }, ctx);
});
