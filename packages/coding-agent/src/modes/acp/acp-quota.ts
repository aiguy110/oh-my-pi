import { createHash } from "node:crypto";
import { resolveUsedFraction, type UsageLimit, type UsageReport, type UsageUnit } from "@oh-my-pi/pi-ai";
import { providerDisplayName } from "@oh-my-pi/pi-catalog/compat/auth";
import type { requestUsageReports } from "../../slash-commands/helpers/usage-report";

/** ACP quota methods (draft "Quotas and Limits" RFD). Both belong to the connection, not a session. */
export const QUOTA_STATUS_METHOD = "quota/status";
export const QUOTA_STATUS_UPDATE_METHOD = "quota/status_update";

/** Reads the usage of every signed-in account; needs no session. */
export type AcpUsageSource = Omit<Parameters<typeof requestUsageReports>[0], "fetchUsageReports"> & {
	fetchUsageReports(signal?: AbortSignal, background?: boolean): Promise<UsageReport[] | null>;
};

export interface QuotaMeter {
	meterId: string;
	label?: string;
	usedPercent?: number;
	used?: number;
	limit?: number;
	remaining?: number;
	unit?: string;
	window?: string;
	resetsAt?: string;
	status?: "ok" | "warning" | "exceeded";
}

export interface QuotaPool {
	poolId: string;
	label?: string;
	state?: "available" | "exhausted";
	meters: QuotaMeter[];
}

/** Payload of both quota methods: every known pool, replacing whatever the client held. */
export interface QuotaSnapshot {
	pools: QuotaPool[];
}

const METER_STATUS = { ok: "ok", warning: "warning", exhausted: "exceeded", unknown: undefined } as const;

/** ACP units are ISO 4217 codes or lowercase names; percent and unknown carry no amounts. */
function amountUnit(unit: UsageUnit): string | undefined {
	if (unit === "percent" || unit === "unknown") return undefined;
	return unit === "usd" ? "USD" : unit;
}

/** `ms` as an ISO 8601 duration in its largest whole unit: 5 h is `PT5H`, 7 days `P7D`. */
function isoDuration(ms: number | undefined): string | undefined {
	if (ms === undefined || !Number.isFinite(ms) || ms < 1000) return undefined;
	const seconds = Math.round(ms / 1000);
	if (seconds % 86_400 === 0) return `P${seconds / 86_400}D`;
	if (seconds % 3600 === 0) return `PT${seconds / 3600}H`;
	if (seconds % 60 === 0) return `PT${seconds / 60}M`;
	return `PT${seconds}S`;
}

function isoTime(ms: number | undefined): string | undefined {
	if (ms === undefined) return undefined;
	const date = new Date(ms);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function toMeter(limit: UsageLimit, meterId: string): QuotaMeter {
	const { amount, window } = limit;
	const usedFraction = resolveUsedFraction(limit);
	const unit = amountUnit(amount.unit);
	// Without a reported unit the amounts still stand, except percentages, which `usedPercent` carries.
	const amounts = amount.unit === "percent" ? undefined : amount;
	// JSON drops the undefined fields, which is how ACP spells "not reported".
	return {
		meterId,
		label: limit.label,
		usedPercent: usedFraction === undefined ? undefined : Math.round(usedFraction * 1000) / 10,
		used: amounts?.used,
		limit: amounts?.limit,
		remaining: amounts?.remaining,
		unit,
		window: isoDuration(window?.durationMs),
		resetsAt: isoTime(window?.resetsAt),
		status: METER_STATUS[limit.status ?? "unknown"],
	};
}

function metadataText(report: UsageReport, key: string): string | undefined {
	const value = report.metadata?.[key];
	return typeof value === "string" && value ? value : undefined;
}

/** What tells one account of a provider from another; stable across reads. */
function accountKey(report: UsageReport): string | undefined {
	const scope = report.limits[0]?.scope;
	const account =
		metadataText(report, "accountId") ??
		scope?.accountId ??
		metadataText(report, "email") ??
		metadataText(report, "projectId") ??
		scope?.projectId;
	const org = metadataText(report, "orgId") ?? scope?.orgId;
	return account || org ? `${account ?? ""}\0${org ?? ""}` : undefined;
}

/**
 * Maps usage reports to one ACP quota snapshot. An account's umbrella limits form the pool
 * `<provider>:<account hash>` (`<provider>` when the account is unknown); limits scoped to one
 * model or tier form pools of their own, since running out of one leaves the others usable.
 */
export function toQuotaSnapshot(reports: readonly UsageReport[]): QuotaSnapshot {
	const pools = new Map<string, QuotaPool>();
	for (const report of reports) {
		const key = accountKey(report);
		const accountPoolId = key
			? `${report.provider}:${createHash("sha256").update(key).digest("hex").slice(0, 8)}`
			: report.provider;
		const provider = providerDisplayName(report.provider);
		const severalAccounts = reports.some(peer => peer !== report && peer.provider === report.provider);
		const account = severalAccounts
			? (metadataText(report, "email") ?? metadataText(report, "accountId"))
			: undefined;
		const label = account ? `${provider} (${account})` : provider;
		for (const limit of report.limits) {
			const scoped = limit.scope.shared === true ? undefined : (limit.scope.tier ?? limit.scope.modelId);
			const poolId = scoped ? `${accountPoolId}:${scoped}` : accountPoolId;
			let pool = pools.get(poolId);
			if (!pool) {
				pool = { poolId, label: scoped ? `${label}: ${scoped}` : label, meters: [] };
				pools.set(poolId, pool);
			}
			const prefix = `${report.provider}:`;
			const meterId = limit.id.startsWith(prefix) ? limit.id.slice(prefix.length) : limit.id;
			if (pool.meters.some(meter => meter.meterId === meterId)) continue;
			pool.meters.push(toMeter(limit, meterId));
		}
	}
	for (const pool of pools.values()) {
		if (pool.meters.some(meter => meter.status === "exceeded")) pool.state = "exhausted";
		else if (pool.meters.every(meter => meter.status !== undefined)) pool.state = "available";
	}
	return { pools: [...pools.values()] };
}
