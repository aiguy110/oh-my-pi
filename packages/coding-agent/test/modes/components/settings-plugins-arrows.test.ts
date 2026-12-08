import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { createPluginSettingsHost } from "@oh-my-pi/pi-coding-agent/extensibility/plugins/settings-host";
import type { InstalledPlugin } from "@oh-my-pi/pi-coding-agent/extensibility/plugins/types";
import { createPluginSettingsPage } from "../../../src/ui/overlays/plugins/settings";
import { SettingsWindow } from "../../../src/ui/overlays/settings/settings";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import type { TestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { createSettingsHost } from "../../../src/config/settings-ui";
import { mountOverlay } from "../../helpers/overlay-terminal";
import { settingsScreen, setupSettingsWindow } from "../../helpers/settings-window";

const restoreTheme = currentTheme();
afterAll(() => setCurrentTheme(restoreTheme));

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore();
});

const plugin: InstalledPlugin = {
	name: "arrows",
	version: "1.0.0",
	path: "/cache/npm/arrows",
	manifest: {
		version: "1.0.0",
		settings: { thresholds: { type: "string", description: "Tier thresholds" } },
	},
	enabledFeatures: null,
	enabled: true,
};

/** A plugin host listing only `plugin`, whose `thresholds` setting holds `abc`. */
function pluginHost() {
	const host = createPluginSettingsHost(process.cwd());
	spies.push(spyOn(host.manager, "list").mockResolvedValue([plugin]));
	spies.push(spyOn(host.manager, "getPluginSettings").mockResolvedValue({ thresholds: "abc" }));
	spies.push(spyOn(host, "createMarketplaceManager").mockRejectedValue(new Error("no marketplace")));
	return host;
}

/** The tab drawn on the selection band: the only strong tab with a band behind it. */
function highlightedTab(term: TestTerminal): string {
	const rows = term.fullscreen() ?? term.screen();
	for (const row of rows) {
		const strong = /\u001b\[1m\u001b\[48;[0-9;]*m(.*?)\u001b\[22m/s.exec(row);
		if (strong) return Bun.stripANSI(strong[1]!).trim();
	}
	return "";
}

/** Let the host's pending loads land until `needle` shows (bounded). */
async function until(term: TestTerminal, needle: string): Promise<string> {
	for (let i = 0; i < 50 && !settingsScreen(term).includes(needle); i++) await Promise.resolve();
	return settingsScreen(term);
}

const terms: TestTerminal[] = [];
afterEach(() => {
	for (const term of terms.splice(0)) term.dispose();
});

describe("settings plugins page arrows", () => {
	setupSettingsWindow();

	/** The window on the Plugins page with the `thresholds` text field open. */
	async function openTextField(): Promise<TestTerminal> {
		const plugins = pluginHost();
		const term = mountOverlay(
			() =>
				SettingsWindow({
					pluginsPage: createPluginSettingsPage,
					context: {
						availableThinkingLevels: [],
						availableThemes: ["dark"],
						providers: [],
						settings: createSettingsHost(),
						plugins,
					},
					callbacks: { onChange: () => {}, onCancel: () => {} },
				}),
			{ columns: 120, rows: 40, focusKind: "__root__" },
		);
		terms.push(term);
		term.press("left");
		expect(highlightedTab(term)).toContain("Plugins");
		await until(term, "arrows");
		term.press("enter");
		await until(term, "thresholds");
		term.press("down");
		term.press("enter");
		expect(await until(term, "to save")).toContain("abc");
		return term;
	}

	it("moves the text cursor with ←/→ instead of switching pages", async () => {
		const term = await openTextField();
		term.press("left");
		term.press("left");
		term.type("X");
		term.press("right");
		term.type("Y");
		expect(highlightedTab(term)).toContain("Plugins");
		expect(settingsScreen(term)).toContain("aXbYc");
	});

	it("leaves ←/→ to the page tabs once the field closes", async () => {
		const term = await openTextField();
		term.press("escape");
		term.press("right");
		expect(highlightedTab(term)).toContain("Appearance");
	});
});
