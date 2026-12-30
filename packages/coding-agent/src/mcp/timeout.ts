import { logger } from "@oh-my-pi/pi-utils";

const DEFAULT_MCP_TIMEOUT_MS = 30_000;
const DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS = 600_000;
/** Hard cap on a default-deadline tool call that keeps reporting progress. */
const DEFAULT_MCP_TOOL_CALL_MAX_TOTAL_MS = 3_600_000;
const MCP_TIMEOUT_ENV = "OMP_MCP_TIMEOUT_MS";
const DEFAULT_MCP_STARTUP_TIMEOUT_MS = 250;
const MCP_STARTUP_TIMEOUT_ENV = "OMP_MCP_STARTUP_TIMEOUT_MS";

function envTimeoutMs(): number | undefined {
	const raw = Bun.env[MCP_TIMEOUT_ENV]?.trim();
	if (!raw) return undefined;
	const value = Number(raw);
	if (Number.isFinite(value) && value >= 0) return value;
	logger.warn("Ignoring invalid OMP_MCP_TIMEOUT_MS env value; expected a non-negative number", {
		value: raw,
	});
	return undefined;
}

export function resolveMCPTimeoutMs(configTimeout?: number): number {
	return envTimeoutMs() ?? configTimeout ?? DEFAULT_MCP_TIMEOUT_MS;
}

/** Headroom over a tool's own requested wait, so its result can still arrive. */
const TOOL_TIMEOUT_ARG_MARGIN_MS = 30_000;
const SECONDS_ARG = /(?:^|_)(?:s|sec|secs|seconds?)$|Seconds?$|Secs?$/;
const MILLISECONDS_ARG = /(?:^|_)ms$|Ms$|_?millis(?:econds)?$/i;
const TIMEOUT_ARG = /^(?:timeout|wait|deadline|max_?wait)/i;

/**
 * The longest wait a `tools/call`'s own arguments ask for (`timeout`, `timeout_ms`,
 * `timeoutInSeconds`, `wait_seconds`, …), in ms. A bare `timeout` reads as seconds
 * up to 1000 and as milliseconds above.
 */
export function requestedToolTimeoutMs(args: unknown): number | undefined {
	if (typeof args !== "object" || args === null || Array.isArray(args)) return undefined;
	let longest: number | undefined;
	for (const [key, value] of Object.entries(args)) {
		if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || !TIMEOUT_ARG.test(key)) continue;
		const ms = MILLISECONDS_ARG.test(key) ? value : SECONDS_ARG.test(key) || value <= 1000 ? value * 1000 : value;
		longest = longest === undefined ? ms : Math.max(longest, ms);
	}
	return longest;
}

/** Deadline for one request: `timeoutMs` restarts on progress, `maxTotalMs` bounds the whole call. */
export interface MCPRequestDeadline {
	timeoutMs: number;
	maxTotalMs: number;
}

/**
 * Deadline for one request. A configured timeout (`OMP_MCP_TIMEOUT_MS` or the server's `timeout`) is a
 * hard cap, as are handshakes and listings. A `tools/call` without one gets
 * {@link DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS}, restarted by progress up to
 * {@link DEFAULT_MCP_TOOL_CALL_MAX_TOTAL_MS}. Neither is ever shorter than the wait the call's own
 * arguments request.
 */
export function resolveMCPRequestDeadline(
	configTimeout: number | undefined,
	method: string,
	params?: Record<string, unknown>,
): MCPRequestDeadline {
	const configured = envTimeoutMs() ?? configTimeout;
	if (method !== "tools/call") {
		const timeoutMs = configured ?? DEFAULT_MCP_TIMEOUT_MS;
		return { timeoutMs, maxTotalMs: timeoutMs };
	}
	const base = configured ?? DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS;
	if (!isMCPTimeoutEnabled(base)) return { timeoutMs: base, maxTotalMs: base };
	const requested = requestedToolTimeoutMs(params?.arguments);
	const timeoutMs = requested === undefined ? base : Math.max(base, requested + TOOL_TIMEOUT_ARG_MARGIN_MS);
	const maxTotalMs = configured === undefined ? Math.max(timeoutMs, DEFAULT_MCP_TOOL_CALL_MAX_TOTAL_MS) : timeoutMs;
	return { timeoutMs, maxTotalMs };
}

/**
 * The running deadline of one call. It stands still while the user is being asked something
 * ({@link hold}) and goes on with the time that was left once they answered; a call that spans
 * several requests (`input_required` round trips) passes the same deadline to each.
 */
export class MCPDeadline {
	readonly timeoutMs: number;
	readonly #maxTotalMs: number;
	#expiresAt = Number.POSITIVE_INFINITY;
	#capAt = Number.POSITIVE_INFINITY;
	#holds = 0;
	/** When the running hold began: the time this deadline reads until it is released. */
	#heldAt = 0;
	#timer: NodeJS.Timeout | undefined;
	#onExpire: ((limitMs: number) => void) | undefined;

	constructor(limits: MCPRequestDeadline) {
		this.timeoutMs = limits.timeoutMs;
		this.#maxTotalMs = limits.maxTotalMs;
		this.reset();
	}

	/** When the deadline passes; `Infinity` while it is disabled or held. */
	get expiresAt(): number {
		return this.#holds > 0 ? Number.POSITIVE_INFINITY : this.#expiresAt;
	}

	/** Start over with the whole time, as for a call sent anew. */
	reset(): void {
		if (!isMCPTimeoutEnabled(this.timeoutMs)) return;
		this.#capAt = this.#now() + this.#maxTotalMs;
		this.restart();
	}

	/** Restart the timeout, as progress does, never past the call's hard cap. */
	restart(): void {
		if (!isMCPTimeoutEnabled(this.timeoutMs)) return;
		this.#expiresAt = Math.min(this.#now() + this.timeoutMs, this.#capAt);
		this.#arm();
	}

	/** Call `onExpire` with the limit that was reached when the deadline passes, until {@link unwatch}. */
	watch(onExpire: (limitMs: number) => void): void {
		this.#onExpire = onExpire;
		this.#arm();
	}

	unwatch(): void {
		this.#onExpire = undefined;
		clearTimeout(this.#timer);
	}

	/** Stop the clock until the returned function is called; overlapping holds end with the last one. */
	hold(): () => void {
		if (this.#holds++ === 0) {
			this.#heldAt = Date.now();
			clearTimeout(this.#timer);
		}
		let released = false;
		return () => {
			if (released) return;
			released = true;
			if (--this.#holds > 0) return;
			const heldMs = Date.now() - this.#heldAt;
			this.#expiresAt += heldMs;
			this.#capAt += heldMs;
			this.#arm();
		};
	}

	#now(): number {
		return this.#holds > 0 ? this.#heldAt : Date.now();
	}

	#arm(): void {
		clearTimeout(this.#timer);
		const onExpire = this.#onExpire;
		if (!onExpire || this.expiresAt === Number.POSITIVE_INFINITY) return;
		const limitMs = this.#expiresAt < this.#capAt ? this.timeoutMs : this.#maxTotalMs;
		this.#timer = setTimeout(() => onExpire(limitMs), Math.max(0, this.#expiresAt - Date.now()));
	}
}

/** Resolve the non-blocking discovery window; zero waits for initial connections to settle. */
export function resolveMCPStartupTimeoutMs(configTimeout?: number): number {
	const raw = Bun.env[MCP_STARTUP_TIMEOUT_ENV]?.trim();
	if (raw) {
		const value = Number(raw);
		if (Number.isFinite(value) && value >= 0) return value;
		logger.warn("Ignoring invalid OMP_MCP_STARTUP_TIMEOUT_MS env value; expected a non-negative number", {
			value: raw,
		});
	}
	return configTimeout ?? DEFAULT_MCP_STARTUP_TIMEOUT_MS;
}

export function isMCPTimeoutEnabled(timeoutMs: number): boolean {
	return timeoutMs > 0;
}

export function describeMCPTimeout(timeoutMs: number): string {
	return isMCPTimeoutEnabled(timeoutMs) ? `${timeoutMs}ms` : "disabled";
}
