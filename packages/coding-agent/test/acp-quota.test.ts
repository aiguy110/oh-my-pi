import { describe, expect, it } from "bun:test";
import type { UsageLimit, UsageReport } from "@oh-my-pi/pi-ai";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { AcpAgent } from "@oh-my-pi/pi-coding-agent/modes/acp/acp-agent";
import { type AcpUsageSource, toQuotaSnapshot } from "@oh-my-pi/pi-coding-agent/modes/acp/acp-quota";
import type { AgentSideConnection } from "@oh-my-pi/pi-utils/acp";

const HOUR = 3_600_000;

function limit(id: string, overrides: Partial<UsageLimit> = {}): UsageLimit {
	return {
		id,
		label: id,
		scope: { provider: "anthropic", shared: true },
		amount: { used: 14, limit: 100, remaining: 86, usedFraction: 0.14, unit: "percent" },
		status: "ok",
		...overrides,
	};
}

function report(limits: UsageLimit[], metadata: Record<string, unknown> = { accountId: "a" }): UsageReport {
	return { provider: "anthropic", fetchedAt: 0, limits, metadata };
}

function agentWith(source?: AcpUsageSource): AcpAgent {
	const connection = { signal: new AbortController().signal } as AgentSideConnection;
	const noSession = async () => {
		throw new Error("quota must not create a session");
	};
	return new AcpAgent(connection, noSession, undefined, source);
}

function source(read: () => Promise<UsageReport[] | null>): AcpUsageSource {
	return {
		settings: Settings.isolated(),
		modelRegistry: { authStorage: {} } as AcpUsageSource["modelRegistry"],
		fetchUsageReports: read,
	};
}

describe("toQuotaSnapshot", () => {
	it("reports percentages, ISO windows and reset times without inventing amounts", () => {
		const snapshot = toQuotaSnapshot([
			report([
				limit("anthropic:5h", {
					window: { id: "5h", label: "5 Hour", durationMs: 5 * HOUR, resetsAt: Date.UTC(2026, 11, 27, 22, 30) },
				}),
				limit("anthropic:7d", {
					window: { id: "7d", label: "7 Day", durationMs: 168 * HOUR },
					amount: { unit: "unknown" },
					status: "unknown",
				}),
			]),
		]);
		expect(JSON.parse(JSON.stringify(snapshot.pools[0]!.meters))).toEqual([
			{
				meterId: "5h",
				label: "anthropic:5h",
				usedPercent: 14,
				window: "PT5H",
				resetsAt: "2026-12-27T22:30:00.000Z",
				status: "ok",
			},
			{ meterId: "7d", label: "anthropic:7d", window: "P7D" },
		]);
		expect(snapshot.pools[0]!.state).toBeUndefined();
	});

	it("keeps a model's own limit from exhausting the account pool", () => {
		const { pools } = toQuotaSnapshot([
			report([
				limit("anthropic:5h"),
				limit("anthropic:7d:opus", { scope: { provider: "anthropic", tier: "opus" }, status: "exhausted" }),
			]),
		]);
		expect(pools.map(pool => pool.state)).toEqual(["available", "exhausted"]);
		expect(pools[1]!.poolId).toBe(`${pools[0]!.poolId}:opus`);
	});

	it("separates accounts of one provider under IDs that do not depend on their order", () => {
		const first = report([limit("anthropic:5h")], { accountId: "a" });
		const second = report([limit("anthropic:5h")], { accountId: "b" });
		const ids = toQuotaSnapshot([first, second]).pools.map(pool => pool.poolId);
		expect(new Set(ids).size).toBe(2);
		expect(toQuotaSnapshot([second]).pools[0]!.poolId).toBe(ids[1]!);
	});
});

describe("quota/status", () => {
	it("is advertised and answered without a session", async () => {
		const agent = agentWith(source(async () => [report([limit("anthropic:5h")])]));
		const { agentCapabilities } = await agent.initialize({ protocolVersion: 1, clientCapabilities: {} });
		expect(agentCapabilities).toHaveProperty("quota", {});
		expect(await agent.extMethod("quota/status", {})).toMatchObject({ pools: [{ meters: [{ usedPercent: 14 }] }] });
	});

	it("answers with no pools when no account reports usage, and fails when the read fails", async () => {
		expect(await agentWith(source(async () => null)).extMethod("quota/status", {})).toEqual({ pools: [] });
		const broken = source(async () => {
			throw new Error("offline");
		});
		expect(agentWith(broken).extMethod("quota/status", {})).rejects.toThrow("offline");
	});

	it("is not advertised without a usage source", async () => {
		const { agentCapabilities } = await agentWith().initialize({ protocolVersion: 1, clientCapabilities: {} });
		expect(agentCapabilities).not.toHaveProperty("quota");
	});
});
