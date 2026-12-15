import type { AssistantMessage, ImageContent, UserContentBlock } from "@oh-my-pi/pi-ai";
import { getBlobsDir, logger, prompt, truncate } from "@oh-my-pi/pi-utils";
import {
	type AgentSideConnection,
	type ContentBlock,
	type PromptResponse,
	RequestError,
	type SessionNotification,
	type SubagentWorkState,
} from "@oh-my-pi/pi-utils/acp";
import userTurnNoteTemplate from "../../prompts/system/acp-subagent-user-turn.md" with { type: "text" };
import { AgentLifecycleManager } from "../../registry/agent-lifecycle";
import { type AgentRef, AgentRegistry, isResumable, type RegistryEvent } from "../../registry/agent-registry";
import { AgentSession, type AgentSessionEvent } from "../../session/agent-session";
import { type AgentSessionHandle, isLocalAgentSession } from "../../session/agent-session-handle";
import { BlobStore, resolveImageDataSync } from "../../session/blob-store";
import { escapeHarnessTags } from "../../session/harness-tags";
import { isSilentAbort, USER_INTERRUPT_LABEL } from "../../session/messages";
import {
	type SubagentEventPayload,
	type SubagentLifecyclePayload,
	TASK_SUBAGENT_EVENT_CHANNEL,
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
} from "../../task";
import type { EventBus } from "../../utils/event-bus";
import {
	type AcpLiveMessageState,
	acpStopReasonForAssistant,
	clearLiveAssistantMessageAfterEvent,
	extractAssistantMessageText,
	getLiveMessageId,
	getLiveMessageProgress,
	mapAgentSessionEventToAcpSessionUpdates,
	mapIncomingAgentMessage,
	prepareLiveAssistantMessage,
} from "./acp-event-mapper";

/**
 * omp extension carried on every `subagent_update` as `_meta.omp`: what the
 * client may do with the child session right now. `canPrompt`: `session/prompt`
 * with the child id is accepted (a running child is steered, an idle one
 * revived for a new turn). `canCancel`: `session/cancel` with the child id
 * stops its current run. Re-sent whenever either flag changes.
 */
export interface AcpSubagentCapabilities {
	canPrompt: boolean;
	canCancel: boolean;
}

/** What `_omp/subagent/send_to_parent` hands to the parent agent, from the child agent. */
export interface AcpSubagentParentMessage {
	/** omp agent id of the child (the sender). */
	from: string;
	/** omp agent id of the child's immediate parent (the recipient). */
	to: string;
	/** Whether the parent is this ACP root session rather than another subagent. */
	toRoot: boolean;
	body: string;
}

/** `customType` of the parent note a user-prompted child turn leaves (see {@link AcpSubagentStreams.prompt}). */
export const ACP_SUBAGENT_USER_TURN_MESSAGE_TYPE = "acp-subagent-user-turn";

const NOTE_REQUEST_MAX_CHARS = 500;
const NOTE_REPLY_MAX_CHARS = 2000;

/** Waits for a child's next idle report after it was seen running. */
interface IdleWaiter {
	/** Set once the child was running after the waiter was registered (or when it already was). */
	sawRunning: boolean;
	resolve(state: SubagentWorkState): void;
	reject(error: Error): void;
}

/** A client prompt for a child still reviving it; a cancel marks it so it never starts. */
interface PendingChildPrompt {
	cancelled: boolean;
}

/** What the child's last finished turn ended on, read from its `agent_end`. */
interface ChildTurnEnd {
	/** Final assistant text, `""` when the turn ended without one. */
	reply: string;
	stopReason: PromptResponse["stopReason"];
	/** Whether the turn ended with an accepted `yield`, whose result lives at `agent://<id>`. */
	yielded: boolean;
}

interface ChildStream extends AcpLiveMessageState {
	/** omp agent id (registry id) of the child. */
	agentId: string;
	/** omp agent id of the immediate parent. */
	parentAgentId: string;
	/** Transcript the child's frames named; tells this child's registry ref from a same-id agent of another session. */
	sessionFile: string | undefined;
	/** ACP session id the child's own traffic is addressed to. */
	sessionId: string;
	/** ACP session id of the immediate parent, which carries this child's `subagent_update`s. */
	parentSessionId: string;
	title: string;
	description: string | undefined;
	/** Latest work-state snapshot, re-sent when the parent session is loaded again. */
	state: SubagentWorkState;
	toolArgsById: Map<string, unknown>;
	/** Runs started in this child; numbers each run's delegated prompt. */
	runs: number;
	/**
	 * Runs started but not yet terminal. A wake turn can start before the
	 * previous run emits its terminal frame, so idle is reported only when
	 * the last active run ends.
	 */
	activeRuns: number;
	/** Until the run's first assistant message, an agent-attributed user message is the parent's delegation. */
	awaitingAssignment: boolean;
	/** Whether the current turn streamed an assistant error to the client. */
	turnErrorEmitted: boolean;
	/**
	 * Timestamps of assistant messages whose turn ended before their own
	 * `message_end` was mapped. Their events can still arrive later, even after
	 * further turns or runs; they are dropped, because the end-of-turn fallback
	 * already handled them, until that `message_end` drains the entry.
	 */
	settledMessageTimestamps: Set<number>;
	/** The child session's own cwd (its worktree for isolated runs), read from its registry ref. */
	cwd: string | undefined;
	/** Whether the child's spawn prompt was sent (see {@link AcpSubagentStreams.#sendSpawnPrompt}). */
	spawnPromptSent: boolean;
	/** Capabilities last advertised in `_meta.omp`. */
	capabilities: AcpSubagentCapabilities;
	/** Client prompts waiting for this child's current turn to end. */
	idleWaiters: Set<IdleWaiter>;
	/** Client prompts still reviving this child. */
	pendingPrompts: Set<PendingChildPrompt>;
	/** Whether the current turn called `yield` successfully. */
	turnYielded: boolean;
	/** Turns ended so far (`agent_end`s); tells a client prompt's turn from an earlier one. */
	turnEnds: number;
	lastTurn: ChildTurnEnd | undefined;
}

const IDLE_STATE_BY_LIFECYCLE: Record<Exclude<SubagentLifecyclePayload["status"], "started">, SubagentWorkState> = {
	completed: { state: "idle", stopReason: "end_turn" },
	failed: { state: "idle", stopReason: "error" },
	aborted: { state: "idle", stopReason: "cancelled" },
};

/**
 * Exposes the subagents of one ACP session as ACP child sessions (unstable
 * RFD "Subagent Sessions"). Each child is announced on its immediate parent's
 * stream with `subagent_update` before any traffic that names it; its
 * messages, thoughts and tool calls then stream under the child's session id,
 * and its current-work state is mirrored on the parent association.
 *
 * Only children whose parent is this session or an already-exposed child are
 * exposed: parentage comes from the agent registry and is never guessed.
 * Notifications are written as soon as the subagent bus delivers each frame;
 * the connection writes in call order, so the announcement precedes the
 * child's traffic and any later parent message that names the child. Until
 * {@link start} is called, notifications are held back: a client may drop
 * traffic for a session id it has not received yet.
 *
 * Clients may also drive a child (`session/prompt` and `session/cancel` with
 * the child id); each `subagent_update` advertises whether that is possible
 * right now in `_meta.omp` ({@link AcpSubagentCapabilities}). Cancelling only
 * aborts the child's current run: a kept-alive child stays available for later
 * work, as the RFD requires.
 */
export class AcpSubagentStreams {
	readonly #connection: AgentSideConnection;
	readonly #session: AgentSession;
	/** The handle the client knows the root by; outlives a session replaced under it. */
	readonly #protocolSessionId: string;
	readonly #children = new Map<string, ChildStream>();
	readonly #blobs = new BlobStore(getBlobsDir());
	readonly #unsubscribers: Array<() => void>;
	/** Held-back notifications until {@link start}; `undefined` once streaming. */
	#pending: SessionNotification[] | undefined = [];

	constructor(
		connection: AgentSideConnection,
		session: AgentSession,
		subagentEventBus: EventBus,
		protocolSessionId = session.sessionId,
	) {
		this.#connection = connection;
		this.#session = session;
		this.#protocolSessionId = protocolSessionId;
		this.#unsubscribers = [
			subagentEventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data => {
				this.#handleLifecycle(data as SubagentLifecyclePayload);
			}),
			subagentEventBus.on(TASK_SUBAGENT_EVENT_CHANNEL, data => {
				this.#handleEvent(data as SubagentEventPayload);
			}),
			AgentRegistry.global().onChange(event => this.#handleRegistryEvent(event)),
		];
	}

	/** ACP session id of an omp agent in this session's tree, or `undefined` when it is not exposed. */
	resolveAgentSessionId(agentId: string): string | undefined {
		// Held-back announcements have not reached the client, so direct root traffic may not name a child yet.
		if (this.#pending && agentId !== this.#session.getAgentId()) return undefined;
		return this.#routing.resolveAgentSessionId(agentId);
	}

	/** Whether `sessionId` names a child session exposed by this stream. */
	hasChild(sessionId: string): boolean {
		return this.#childBySessionId(sessionId) !== undefined;
	}

	/**
	 * `session/prompt` for a child session. A running child takes the message
	 * as a steer at its next step boundary (its run is never interrupted); an
	 * idle child is revived if parked and runs a new turn on its own transcript.
	 * Resolves once that turn (or the steered run) ends, after its idle
	 * `subagent_update`. The turn's result is not delivered to the parent agent;
	 * the parent instead gets a non-waking note of the exchange (see
	 * {@link #noteParent}). Throws `-32600` with `reason: "subagent_unavailable"`
	 * when the child can no longer take messages.
	 */
	async prompt(sessionId: string, text: string, images: ImageContent[]): Promise<PromptResponse> {
		const child = this.#childBySessionId(sessionId);
		if (!child) throw RequestError.resourceNotFound(sessionId);
		const pending: PendingChildPrompt = { cancelled: false };
		child.pendingPrompts.add(pending);
		let session: AgentSessionHandle;
		try {
			session = await this.#reviveChild(child);
		} finally {
			child.pendingPrompts.delete(pending);
		}
		if (pending.cancelled) return { stopReason: "cancelled" };
		// A running child takes the message within its current run; that run's end ends this prompt.
		const steered = session.isStreaming;
		const waiter = this.#waitForIdle(child, steered || child.state.state === "running");
		const turnEndsBefore = child.turnEnds;
		let invoked: boolean;
		try {
			invoked = await session.prompt(text, {
				...(images.length > 0 ? { images } : {}),
				streamingBehavior: "steer",
				deliverResultToParent: false,
			});
		} catch (error) {
			child.idleWaiters.delete(waiter.waiter);
			throw error;
		}
		let cancelled = false;
		if (waiter.waiter.sawRunning) {
			const state = await waiter.promise;
			cancelled = state.state === "idle" && state.stopReason === "cancelled";
		} else {
			// No run reported a turn: a local command, or nothing reached the agent.
			child.idleWaiters.delete(waiter.waiter);
			if (!invoked) return { stopReason: "end_turn" };
		}
		const turnEnd = child.turnEnds > turnEndsBefore ? child.lastTurn : undefined;
		const stopReason = cancelled ? "cancelled" : (turnEnd?.stopReason ?? "end_turn");
		await this.#noteParent(child, text, steered, stopReason, turnEnd);
		return { stopReason };
	}

	/**
	 * `session/cancel` for a child session: abort only the child's current run
	 * (and any prompt still reviving it). The parent's run and the child's
	 * registry entry are untouched, so a kept-alive child can be prompted again.
	 */
	async cancel(sessionId: string): Promise<void> {
		const child = this.#childBySessionId(sessionId);
		if (!child) throw RequestError.resourceNotFound(sessionId);
		for (const pending of child.pendingPrompts) pending.cancelled = true;
		const session = this.#liveRef(child)?.session;
		if (!session || (!session.isStreaming && child.state.state !== "running")) return;
		await session.abort({ reason: USER_INTERRUPT_LABEL });
	}

	/**
	 * What `_omp/subagent/send_to_parent` delivers for a child: `text` when
	 * given, else the child's latest reply (or a pointer to its yielded result).
	 * `undefined` for an unknown child; throws `-32602` when there is nothing
	 * to send.
	 */
	parentMessage(sessionId: string, text: string | undefined): AcpSubagentParentMessage | undefined {
		const child = this.#childBySessionId(sessionId);
		if (!child) return undefined;
		const last = child.lastTurn;
		const body = text?.trim()
			? text
			: last?.reply.trim()
				? last.reply
				: last?.yielded
					? `My latest result is at agent://${child.agentId}.`
					: undefined;
		if (body === undefined) {
			throw RequestError.invalidParams(
				{ sessionId, reason: "no_result" },
				`subagent ${child.agentId} has no reply to send yet; pass text`,
			);
		}
		return {
			from: child.agentId,
			to: child.parentAgentId,
			toRoot: child.parentSessionId === this.#protocolSessionId,
			body,
		};
	}

	/**
	 * Participant ids for notifications sent through {@link #deliver}. Those
	 * share one ordered stream with the announcements, held back together, so
	 * a known child may always be named.
	 */
	readonly #routing = {
		resolveAgentSessionId: (agentId: string): string | undefined =>
			agentId === this.#session.getAgentId() ? this.#protocolSessionId : this.#children.get(agentId)?.sessionId,
	};

	/**
	 * Report an agent message that reached the root outside an ACP prompt turn
	 * (e.g. a detached child writing to the root), in order with child traffic.
	 */
	reportRootIncoming(message: { customType?: unknown; details?: unknown }): void {
		for (const notification of mapIncomingAgentMessage(message, this.#protocolSessionId, this.#routing)) {
			this.#deliver(notification);
		}
	}

	/** Release `unsubscribe` with this stream. */
	track(unsubscribe: () => void): void {
		this.#unsubscribers.push(unsubscribe);
	}

	/**
	 * Begin streaming once the client knows the root session id, sending any
	 * notifications held back until then in their original order.
	 */
	start(): void {
		const pending = this.#pending;
		if (!pending) return;
		this.#pending = undefined;
		for (const notification of pending) this.#deliver(notification);
	}

	/**
	 * Re-establish every known child, parents before their children, while the
	 * parent session is loaded or resumed again: the client need not have kept
	 * the earlier tree. Routing only; current state follows the response via
	 * {@link reportStates}.
	 */
	announceAll(): void {
		for (const child of this.#children.values()) {
			this.#sendUpdate(child, {
				title: child.title,
				...(child.description ? { description: child.description } : {}),
			});
		}
	}

	/** Send each known child's current work state; called after a load/resume response. */
	reportStates(): void {
		for (const child of this.#children.values()) this.#sendUpdate(child, { state: child.state });
	}

	dispose(): void {
		for (const unsubscribe of this.#unsubscribers) unsubscribe();
		this.#unsubscribers.length = 0;
		for (const child of this.#children.values()) {
			for (const waiter of child.idleWaiters) waiter.reject(RequestError.resourceNotFound(child.sessionId));
			child.idleWaiters.clear();
		}
		this.#children.clear();
	}

	#handleLifecycle(payload: SubagentLifecyclePayload): void {
		const existing = this.#children.get(payload.id);
		if (existing) {
			// A generated label can arrive after the first frame (e.g. on the terminal one).
			const description =
				payload.description && payload.description !== existing.description ? payload.description : undefined;
			if (description) existing.description = description;
			// IRC wake turns, follow-up assignments and revivals restart work in the same child conversation.
			if (payload.status === "started") {
				existing.runs++;
				if (payload.sessionFile) existing.sessionFile = payload.sessionFile;
				// A late `message_end` from the previous run may never have arrived; a new
				// run must not append its text to that run's message. An older run still
				// active owns the streaming message, and the new run's `message_start` resets it.
				if (existing.activeRuns === 0) {
					existing.liveMessageId = undefined;
					existing.liveMessageProgress = undefined;
				}
				existing.activeRuns++;
				existing.awaitingAssignment = true;
				existing.state = { state: "running" };
				for (const waiter of existing.idleWaiters) waiter.sawRunning = true;
			} else {
				existing.activeRuns = Math.max(0, existing.activeRuns - 1);
				// An older run ending while a newer one is active leaves the child running.
				if (existing.activeRuns > 0) {
					if (description) this.#sendUpdate(existing, { description });
					return;
				}
				existing.state = IDLE_STATE_BY_LIFECYCLE[payload.status];
			}
			this.#sendUpdate(existing, { ...(description ? { description } : {}), state: existing.state });
			if (existing.state.state === "idle") this.#settleIdleWaiters(existing);
			return;
		}
		if (payload.status !== "started") return;
		const parentAgentId = AgentRegistry.global().get(payload.id)?.parentId;
		if (parentAgentId === undefined) return;
		const parentSessionId =
			parentAgentId === this.#session.getAgentId()
				? this.#protocolSessionId
				: this.#children.get(parentAgentId)?.sessionId;
		if (parentSessionId === undefined) return;
		const child: ChildStream = {
			agentId: payload.id,
			parentAgentId,
			sessionFile: payload.sessionFile,
			// omp agent ids are unique within one root session's tree, so prefixing the
			// root id keeps child ids unique across the sessions sharing this connection.
			sessionId: `${this.#protocolSessionId}/${payload.id}`,
			parentSessionId,
			title: payload.id,
			description: payload.description,
			state: { state: "running" },
			toolArgsById: new Map(),
			runs: 1,
			activeRuns: 1,
			awaitingAssignment: true,
			turnErrorEmitted: false,
			settledMessageTimestamps: new Set(),
			cwd: undefined,
			spawnPromptSent: false,
			liveMessageId: undefined,
			liveMessageProgress: undefined,
			capabilities: { canPrompt: false, canCancel: false },
			idleWaiters: new Set(),
			pendingPrompts: new Set(),
			turnYielded: false,
			turnEnds: 0,
			lastTurn: undefined,
		};
		this.#children.set(payload.id, child);
		this.#sendUpdate(child, {
			title: child.title,
			...(child.description ? { description: child.description } : {}),
			state: child.state,
		});
	}

	#handleEvent(payload: SubagentEventPayload): void {
		const child = this.#children.get(payload.id);
		if (!child) return;
		// The session is attached to the ref once constructed, before it emits events.
		const session = AgentRegistry.global().get(payload.id)?.session;
		child.cwd ??= session?.sessionManager.getCwd();
		if (session && !child.spawnPromptSent) this.#sendSpawnPrompt(child, session);
		for (const notification of this.#mapChildEvent(child, payload.event)) this.#deliver(notification);
	}

	/**
	 * Send the per-spawn block of the child's system prompt (Role, Context, Plan, Coop, Completion
	 * from `subagent-system-prompt.md`) once, as `_meta.omp.spawnPrompt`, so a client can show what
	 * the child was given beyond its assignment, notably the parent's shared `context`. The task
	 * executor appends that block after the default blocks the child shares with its parent, so it is
	 * the session's last base block.
	 */
	#sendSpawnPrompt(child: ChildStream, session: AgentSessionHandle): void {
		child.spawnPromptSent = true;
		if (!isLocalAgentSession(session)) return;
		const spawnPrompt = session.baseSystemPrompt.at(-1);
		if (spawnPrompt) this.#sendUpdate(child, {}, { spawnPrompt });
	}

	#mapChildEvent(child: ChildStream, event: AgentSessionEvent): SessionNotification[] {
		if (event.type === "message_start" && event.message.role === "assistant") child.awaitingAssignment = false;
		if (event.type === "message_end" && event.message.role === "user") {
			// A turn the user opened (a client prompt to this child) has no delegated assignment.
			if (event.message.attribution === "user") {
				child.awaitingAssignment = false;
				return [];
			}
			// A run opens with the work its parent delegated (the initial task or a
			// workpool/vibe follow-up); later agent-attributed user messages are
			// harness notices, and parent messages arrive as IRC traffic instead.
			if (!child.awaitingAssignment || event.message.attribution !== "agent") return [];
			child.awaitingAssignment = false;
			const content = event.message.content;
			return [
				{
					sessionId: child.sessionId,
					update: {
						sessionUpdate: "session_message",
						messageId: `assignment:${child.sessionId}:${child.runs}`,
						senderSessionId: child.parentSessionId,
						recipientSessionId: child.sessionId,
						content: typeof content === "string" ? [{ type: "text", text: content }] : toAcpContent(content),
					},
				},
			];
		}
		if (event.type === "tool_execution_start" || event.type === "tool_execution_update") {
			child.toolArgsById.set(event.toolCallId, event.args);
		}
		if (
			(event.type === "message_start" || event.type === "message_update" || event.type === "message_end") &&
			event.message.role === "assistant" &&
			child.settledMessageTimestamps.has(event.message.timestamp)
		) {
			if (event.type === "message_end") child.settledMessageTimestamps.delete(event.message.timestamp);
			return [];
		}
		if (event.type === "agent_start") {
			child.turnErrorEmitted = false;
			child.turnYielded = false;
		}
		if (event.type === "tool_execution_end" && event.toolName === "yield" && !event.isError) child.turnYielded = true;
		if (event.type === "agent_end") {
			child.turnEnds++;
			child.lastTurn = this.#turnEnd(child, event);
		}
		const fallback = event.type === "agent_end" ? this.#endOfTurnFallback(child, event) : [];
		prepareLiveAssistantMessage(child, event);
		const notifications = mapAgentSessionEventToAcpSessionUpdates(event, child.sessionId, {
			getMessageId: message => getLiveMessageId(child, message),
			getMessageProgress: message => getLiveMessageProgress(child, message),
			getToolArgs: toolCallId => child.toolArgsById.get(toolCallId),
			resolveImageData: data => resolveImageDataSync(this.#blobs, data),
			// Never fall back to the root cwd: an isolated child's relative paths would
			// then name files in the parent workspace instead of its worktree.
			cwd: child.cwd,
			sessionMessages: this.#routing,
		});
		if (event.type === "tool_execution_end") child.toolArgsById.delete(event.toolCallId);
		clearLiveAssistantMessageAfterEvent(child, event);
		if (event.type === "agent_end") {
			// The next turn (a reminder or follow-up) starts a new message; this
			// turn's late events are recognized through `settledMessageTimestamps`.
			child.liveMessageId = undefined;
			child.liveMessageProgress = undefined;
		}
		if (event.type === "message_update" && event.assistantMessageEvent.type === "error" && notifications.length > 0) {
			child.turnErrorEmitted = true;
		}
		return [...notifications, ...fallback];
	}

	/**
	 * Text the client never received for a finished turn, mirroring the root
	 * session's prompt-turn fallbacks: `agent_end` can overtake the final
	 * assistant `message_end`, leaving its answer unsent, and a request that
	 * fails before streaming emits only `agent_end` with the error.
	 */
	#endOfTurnFallback(
		child: ChildStream,
		event: Extract<AgentSessionEvent, { type: "agent_end" }>,
	): SessionNotification[] {
		const lastAssistant = event.messages.findLast(
			(message): message is AssistantMessage => message.role === "assistant",
		);
		if (!lastAssistant) return [];
		// The in-flight message's `message_end` has not been mapped: expect it late.
		if (child.liveMessageProgress) child.settledMessageTimestamps.add(lastAssistant.timestamp);
		const texts: string[] = [];
		// A live message whose `message_end` has not been mapped yet still holds its progress.
		const progress = child.liveMessageProgress;
		const answer = extractAssistantMessageText(lastAssistant);
		if (progress && !progress.textEmitted && answer) {
			progress.textEmitted = true;
			texts.push(answer);
		}
		if (
			lastAssistant.stopReason === "error" &&
			lastAssistant.errorMessage &&
			!isSilentAbort(lastAssistant) &&
			!child.turnErrorEmitted
		) {
			child.turnErrorEmitted = true;
			texts.push(lastAssistant.errorMessage);
		}
		const messageId = child.liveMessageId ?? crypto.randomUUID();
		return texts.map(text => ({
			sessionId: child.sessionId,
			update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, messageId },
		}));
	}

	/** What a turn that ended on `event` leaves for a client prompt and `send_to_parent`. */
	#turnEnd(child: ChildStream, event: Extract<AgentSessionEvent, { type: "agent_end" }>): ChildTurnEnd {
		const lastAssistant = event.messages.findLast(
			(message): message is AssistantMessage => message.role === "assistant",
		);
		return {
			reply: lastAssistant ? extractAssistantMessageText(lastAssistant) : "",
			stopReason: acpStopReasonForAssistant(lastAssistant),
			yielded: child.turnYielded,
		};
	}

	#childBySessionId(sessionId: string): ChildStream | undefined {
		const prefix = `${this.#protocolSessionId}/`;
		if (!sessionId.startsWith(prefix)) return undefined;
		const child = this.#children.get(sessionId.slice(prefix.length));
		return child?.sessionId === sessionId ? child : undefined;
	}

	/**
	 * The child's registry ref, unless its id now names another agent: the
	 * process-global registry keeps one ref per id, and agents of other
	 * sessions may reuse it, so the ref must still carry the child's transcript.
	 */
	#liveRef(child: ChildStream): AgentRef | undefined {
		const ref = AgentRegistry.global().get(child.agentId);
		if (ref?.kind !== "sub") return undefined;
		if (child.sessionFile !== undefined && ref.sessionFile !== child.sessionFile) return undefined;
		return ref;
	}

	#capabilities(child: ChildStream): AcpSubagentCapabilities {
		const ref = this.#liveRef(child);
		if (!ref) return { canPrompt: false, canCancel: false };
		return {
			// A live session takes a steer or a new turn; a parked or killed one is revived from its transcript.
			canPrompt: ref.session !== null || isResumable(ref),
			canCancel: ref.session !== null && child.state.state === "running",
		};
	}

	/** Re-advertise a child whose capabilities changed with its registry ref (attached, parked, released, …). */
	#handleRegistryEvent(event: RegistryEvent): void {
		const child = this.#children.get(event.ref.id);
		if (!child) return;
		const next = this.#capabilities(child);
		if (next.canPrompt === child.capabilities.canPrompt && next.canCancel === child.capabilities.canCancel) return;
		this.#sendUpdate(child, {});
	}

	/** The child's live session for a client prompt, reviving a parked or killed child from its transcript. */
	async #reviveChild(child: ChildStream): Promise<AgentSessionHandle> {
		const unavailable = (detail: string): RequestError =>
			new RequestError(-32600, `Invalid request: subagent ${child.agentId} cannot take messages: ${detail}`, {
				sessionId: child.sessionId,
				reason: "subagent_unavailable",
			});
		if (!this.#liveRef(child)) throw unavailable("it was released");
		let session: AgentSessionHandle;
		try {
			session = await AgentLifecycleManager.global().ensureLive(child.agentId);
		} catch (error) {
			throw unavailable(error instanceof Error ? error.message : String(error));
		}
		// The revive awaits: the child may meanwhile be released, or its id taken by another agent.
		if (this.#liveRef(child)?.session !== session) throw unavailable("it changed while being revived");
		return session;
	}

	/** A waiter for the child's next idle report once it runs; `running` when it already is. */
	#waitForIdle(child: ChildStream, running: boolean): { waiter: IdleWaiter; promise: Promise<SubagentWorkState> } {
		const { promise, resolve, reject } = Promise.withResolvers<SubagentWorkState>();
		const waiter: IdleWaiter = { sawRunning: running, resolve, reject };
		child.idleWaiters.add(waiter);
		return { waiter, promise };
	}

	#settleIdleWaiters(child: ChildStream): void {
		for (const waiter of child.idleWaiters) {
			if (!waiter.sawRunning) continue;
			child.idleWaiters.delete(waiter);
			waiter.resolve(child.state);
		}
	}

	/**
	 * Leave the parent agent a record of a user-prompted child turn without
	 * waking it, like a finished `/tan`: appended to its context now when it is
	 * idle, else queued for its next prompt (`deliverAs: "nextTurn"`). A nested
	 * parent homed on a worker thread has no such channel and gets no note.
	 */
	async #noteParent(
		child: ChildStream,
		request: string,
		steered: boolean,
		stopReason: PromptResponse["stopReason"],
		turnEnd: ChildTurnEnd | undefined,
	): Promise<void> {
		const nested = AgentRegistry.global().get(child.parentAgentId)?.session;
		const parent =
			child.parentSessionId === this.#protocolSessionId
				? this.#session
				: nested instanceof AgentSession
					? nested
					: undefined;
		if (!parent) {
			logger.debug("ACP subagent user turn: parent has no local session for a note", { id: child.agentId });
			return;
		}
		const reply = turnEnd?.reply.trim() ?? "";
		const content = prompt.render(userTurnNoteTemplate, {
			agentId: child.agentId,
			steered,
			request: escapeHarnessTags(truncate(request.trim(), NOTE_REQUEST_MAX_CHARS)),
			reply: escapeHarnessTags(truncate(reply, NOTE_REPLY_MAX_CHARS)),
			stopReason,
		});
		try {
			await parent.sendCustomMessage(
				{
					customType: ACP_SUBAGENT_USER_TURN_MESSAGE_TYPE,
					content,
					display: false,
					attribution: "agent",
					details: { agentId: child.agentId, stopReason },
				},
				{ deliverAs: "nextTurn" },
			);
		} catch (error) {
			logger.warn("Failed to note an ACP subagent user turn on its parent", {
				id: child.agentId,
				error: String(error),
			});
		}
	}

	/** Every `subagent_update` carries the child's current capabilities in `_meta.omp`. */
	#sendUpdate(
		child: ChildStream,
		patch: { title?: string; description?: string; state?: SubagentWorkState },
		extra?: { spawnPrompt: string },
	): void {
		child.capabilities = this.#capabilities(child);
		this.#deliver({
			sessionId: child.parentSessionId,
			update: {
				sessionUpdate: "subagent_update",
				sessionId: child.sessionId,
				...patch,
				_meta: { omp: { ...child.capabilities, ...extra } },
			},
		});
	}

	#deliver(notification: SessionNotification): void {
		if (this.#pending) {
			this.#pending.push(notification);
			return;
		}
		this.#connection.sessionUpdate(notification).catch(error => {
			logger.warn("Failed to deliver ACP subagent update", { error: String(error) });
		});
	}
}

/** Map user-message content to ACP blocks; a video becomes its preview image, or a text note without one. */
function toAcpContent(content: UserContentBlock[]): ContentBlock[] {
	return content.map((block): ContentBlock => {
		if (block.type !== "video") return block;
		if (block.preview) return { type: "image", data: block.preview.data, mimeType: block.preview.mimeType };
		return { type: "text", text: `[video: ${block.sourcePath}]` };
	});
}
