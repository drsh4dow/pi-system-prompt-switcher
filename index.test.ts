import { afterEach, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	BeforeAgentStartEvent,
	ExtensionAPI,
	ExtensionCommandContext,
} from "@mariozechner/pi-coding-agent";
import systemPromptSwitcherExtension, {
	discoverSystemPrompts,
	loadSelectedPrompt,
	saveSelectedPrompt,
	selectSystemPrompt,
} from "./extensions/system-prompt-switcher.ts";

const tempDirs: string[] = [];

afterEach(async () => {
	for (const dir of tempDirs.splice(0)) {
		await rm(dir, { force: true, recursive: true });
	}
});

async function tempDir() {
	const dir = await mkdtemp(join(tmpdir(), "pi-system-prompt-switcher-test-"));
	tempDirs.push(dir);
	return dir;
}

test("discovers selectable prompt files from the systems directory", async () => {
	const dir = await tempDir();
	await writeFile(join(dir, "zeta.md"), "Zeta", "utf8");
	await writeFile(join(dir, "alpha.md"), "Alpha", "utf8");
	await writeFile(join(dir, ".hidden.md"), "Hidden", "utf8");

	expect(await discoverSystemPrompts(dir)).toEqual(["alpha.md", "zeta.md"]);
});

test("persists and loads the selected prompt content", async () => {
	const dir = await tempDir();
	const configPath = join(dir, "config", "switcher.json");
	const systemsDir = join(dir, "systems");
	await mkdir(systemsDir);
	await writeFile(
		join(systemsDir, "custom.md"),
		"Custom system prompt",
		"utf8",
	);

	await saveSelectedPrompt(configPath, "custom.md");

	expect(await readFile(configPath, "utf8")).toBe(
		'{\n\t"active": "custom.md"\n}\n',
	);
	expect(await loadSelectedPrompt({ configPath, systemsDir })).toEqual({
		ok: true,
		name: "custom.md",
		path: join(systemsDir, "custom.md"),
		content: "Custom system prompt",
	});
});

test("selecting a prompt validates the name before writing config", async () => {
	const dir = await tempDir();
	const configPath = join(dir, "config.json");
	const systemsDir = join(dir, "systems");
	await mkdir(systemsDir);
	await writeFile(join(systemsDir, "safe.md"), "Safe", "utf8");

	expect(
		await selectSystemPrompt({
			configPath,
			systemsDir,
			name: "../evil.md",
		}),
	).toEqual({
		ok: false,
		error: "Invalid system prompt name: ../evil.md",
	});
	expect(await loadSelectedPrompt({ configPath, systemsDir })).toEqual({
		ok: false,
		error: "No system prompt selected.",
	});

	expect(
		await selectSystemPrompt({ configPath, systemsDir, name: "missing.md" }),
	).toEqual({
		ok: false,
		error: "System prompt not found: missing.md",
	});
	expect(await loadSelectedPrompt({ configPath, systemsDir })).toEqual({
		ok: false,
		error: "No system prompt selected.",
	});
});

test("direct selection rejects symlinks", async () => {
	const dir = await tempDir();
	const configPath = join(dir, "config.json");
	const systemsDir = join(dir, "systems");
	const outside = join(dir, "outside.md");
	await mkdir(systemsDir);
	await writeFile(outside, "Outside", "utf8");
	await symlink(outside, join(systemsDir, "linked.md"));

	expect(
		await selectSystemPrompt({ configPath, systemsDir, name: "linked.md" }),
	).toEqual({
		ok: false,
		error: "System prompt not found: linked.md",
	});
	expect(await loadSelectedPrompt({ configPath, systemsDir })).toEqual({
		ok: false,
		error: "No system prompt selected.",
	});
});

function fakePi() {
	const events: Array<{ event: string; handler: unknown }> = [];
	const commands: Array<{ name: string; options: { handler: unknown } }> = [];
	const pi = {
		on(event: string, handler: unknown) {
			events.push({ event, handler });
		},
		registerCommand(name: string, options: { handler: unknown }) {
			commands.push({ name, options });
		},
	} as unknown as ExtensionAPI;
	return { pi, events, commands };
}

test("active prompt is appended to the effective system prompt", async () => {
	const dir = await tempDir();
	const configPath = join(dir, "config.json");
	const systemsDir = join(dir, "systems");
	await mkdir(systemsDir);
	await writeFile(join(systemsDir, "review.md"), "Review like a hawk.", "utf8");
	await saveSelectedPrompt(configPath, "review.md");
	const registered = fakePi();

	await systemPromptSwitcherExtension(registered.pi, {
		configPath,
		systemsDir,
	});

	const beforeStart = registered.events.find(
		(event) => event.event === "before_agent_start",
	);
	expect(beforeStart).toBeDefined();
	const result = await (
		beforeStart?.handler as (
			event: BeforeAgentStartEvent,
		) => Promise<{ systemPrompt: string } | undefined>
	)({
		systemPrompt: "Base prompt",
	} as BeforeAgentStartEvent);

	expect(result?.systemPrompt).toBe(
		"Base prompt\n\n## Active system prompt: review.md\n\nReview like a hawk.",
	);
});

test("switch command persists the selection and reloads", async () => {
	const dir = await tempDir();
	const configPath = join(dir, "config.json");
	const systemsDir = join(dir, "systems");
	await mkdir(systemsDir);
	await writeFile(join(systemsDir, "coding.md"), "Code carefully.", "utf8");
	const registered = fakePi();
	let reloads = 0;
	const notices: string[] = [];

	await systemPromptSwitcherExtension(registered.pi, {
		configPath,
		systemsDir,
	});
	const command = registered.commands.find(
		(command) => command.name === "system-prompt",
	);
	expect(command).toBeDefined();
	await (
		command?.options.handler as (
			args: string,
			ctx: ExtensionCommandContext,
		) => Promise<void>
	)("coding.md", {
		hasUI: true,
		ui: {
			notify(message: string) {
				notices.push(message);
			},
		},
		async reload() {
			reloads++;
		},
	} as ExtensionCommandContext);

	expect(await readFile(configPath, "utf8")).toBe(
		'{\n\t"active": "coding.md"\n}\n',
	);
	expect(reloads).toBe(1);
	expect(notices).toEqual([
		"Switched active system prompt to coding.md. Reloading Pi...",
	]);
});

test("blank switch command lets interactive users pick a prompt", async () => {
	const dir = await tempDir();
	const configPath = join(dir, "config.json");
	const systemsDir = join(dir, "systems");
	await mkdir(systemsDir);
	await writeFile(join(systemsDir, "first.md"), "First", "utf8");
	await writeFile(join(systemsDir, "second.md"), "Second", "utf8");
	const registered = fakePi();
	let choices: string[] = [];
	let reloads = 0;

	await systemPromptSwitcherExtension(registered.pi, {
		configPath,
		systemsDir,
	});
	const command = registered.commands.find(
		(command) => command.name === "system-prompt",
	);
	await (
		command?.options.handler as (
			args: string,
			ctx: ExtensionCommandContext,
		) => Promise<void>
	)("", {
		hasUI: true,
		ui: {
			async select(_title: string, options: string[]) {
				choices = options;
				return "second.md";
			},
			notify() {},
		},
		async reload() {
			reloads++;
		},
	} as unknown as ExtensionCommandContext);

	expect(choices).toEqual(["first.md", "second.md"]);
	expect(await loadSelectedPrompt({ configPath, systemsDir })).toEqual({
		ok: true,
		name: "second.md",
		path: join(systemsDir, "second.md"),
		content: "Second",
	});
	expect(reloads).toBe(1);
});

test("file edits are not observed until Pi reloads the extension", async () => {
	const dir = await tempDir();
	const configPath = join(dir, "config.json");
	const systemsDir = join(dir, "systems");
	const promptPath = join(systemsDir, "cached.md");
	await mkdir(systemsDir);
	await writeFile(promptPath, "Before reload", "utf8");
	await saveSelectedPrompt(configPath, "cached.md");
	const registered = fakePi();

	await systemPromptSwitcherExtension(registered.pi, {
		configPath,
		systemsDir,
	});
	await writeFile(promptPath, "After edit", "utf8");
	const beforeStart = registered.events.find(
		(event) => event.event === "before_agent_start",
	);
	const result = await (
		beforeStart?.handler as (
			event: BeforeAgentStartEvent,
		) => Promise<{ systemPrompt: string } | undefined>
	)({
		systemPrompt: "Base prompt",
	} as BeforeAgentStartEvent);

	expect(result?.systemPrompt).toContain("Before reload");
	expect(result?.systemPrompt).not.toContain("After edit");
});

test("missing systems folder falls back to Pi defaults without warning", async () => {
	const dir = await tempDir();
	const configPath = join(dir, "config.json");
	const systemsDir = join(dir, "missing-systems");
	const registered = fakePi();
	const notices: string[] = [];
	await saveSelectedPrompt(configPath, "deleted.md");

	await systemPromptSwitcherExtension(registered.pi, {
		configPath,
		systemsDir,
	});
	const beforeStart = registered.events.find(
		(event) => event.event === "before_agent_start",
	);
	const result = await (
		beforeStart?.handler as (
			event: BeforeAgentStartEvent,
			ctx: { ui: { notify(message: string): void } },
		) => Promise<{ systemPrompt: string } | undefined>
	)({ systemPrompt: "Base prompt" } as BeforeAgentStartEvent, {
		ui: {
			notify(message: string) {
				notices.push(message);
			},
		},
	});

	expect(result).toBeUndefined();
	expect(notices).toEqual([]);
});

test("package metadata follows Pi package distribution conventions", async () => {
	const pkg = (await Bun.file("package.json").json()) as {
		exports?: string;
		files?: string[];
		pi?: { extensions?: string[] };
		peerDependencies?: Record<string, string>;
	};
	const index = await Bun.file("index.ts").text();

	expect(pkg.exports).toBe("./index.ts");
	expect(pkg.pi?.extensions).toEqual([
		"./extensions/system-prompt-switcher.ts",
	]);
	expect(pkg.files).toEqual(["extensions", "index.ts", "README.md"]);
	expect(pkg.peerDependencies).toEqual({
		"@mariozechner/pi-ai": "*",
		"@mariozechner/pi-coding-agent": "*",
		"@mariozechner/pi-tui": "*",
	});
	expect(index).toContain("./extensions/system-prompt-switcher.ts");
});
