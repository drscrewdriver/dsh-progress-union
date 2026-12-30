/**
 * Pure supervisor state machine (no DSH imports).
 *
 * Observes turn/step/tool/output events and classifies facts into:
 *   running / watching / retrying / stalled / ended / idle.
 * It never cancels turns, kills jobs or sends follow-ups; the host only uses tick()'s
 * endSessions to let already-abandoned watching tasks settle, and injects context() as facts.
 */
export const DEFAULT_SUPERVISOR_CONFIG = Object.freeze({
    enabled: true,
    holdOnBackground: false,
    quietGraceMs: 30_000,
    stallMs: 300_000,
    idleStallMs: 120_000,
    bgWatchMaxMs: 900_000,
    sectionMaxChars: 800,
});
export function normalizeSupervisorConfig(input) {
    const raw = (typeof input === 'object' && input !== null ? input : {});
    const n = (value, fallback, min) => {
        const parsed = Number(value);
        return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
    };
    return {
        enabled: raw.enabled !== false,
        holdOnBackground: raw.holdOnBackground === true,
        quietGraceMs: n(raw.quietGraceMs, DEFAULT_SUPERVISOR_CONFIG.quietGraceMs, 1000),
        stallMs: n(raw.stallMs, DEFAULT_SUPERVISOR_CONFIG.stallMs, 5000),
        idleStallMs: n(raw.idleStallMs, DEFAULT_SUPERVISOR_CONFIG.idleStallMs, 5000),
        bgWatchMaxMs: n(raw.bgWatchMaxMs, DEFAULT_SUPERVISOR_CONFIG.bgWatchMaxMs, 10000),
        sectionMaxChars: Math.floor(n(raw.sectionMaxChars, DEFAULT_SUPERVISOR_CONFIG.sectionMaxChars, 200)),
    };
}
const LONG_TOOL = /(?:^|[_-])(?:bash|shell|exec|job|run[_-]?code|terminal|background|subagent|agent|task)(?:$|[_-])/i;
/** True when a tool name looks like a long/background operation that may outlive a turn. */
export function isLongRunningTool(name) {
    return LONG_TOOL.test(String(name || ''));
}
export class Supervisor {
    config;
    states = new Map();
    constructor(config) {
        this.config = normalizeSupervisorConfig(config);
    }
    get enabled() { return this.config.enabled; }
    ensure(sid) {
        const key = String(sid || 'default');
        let state = this.states.get(key);
        if (state === undefined) {
            state = {
                sessionId: key, phase: 'idle',
                turn: { open: false, startedAt: 0, lastEventAt: 0, lastStepAt: 0, steps: 0, openTurns: 0, endedAt: 0, endReason: '' },
                quiet: { watchingSince: 0, lastSignalAt: 0, sawChild: false, sawLongTool: false },
                retry: null, last: { type: '', at: 0, tool: '' },
                counters: { toolErrors: 0, turns: 0, stalledMs: 0 }, agentStatus: '', idleSince: 0, reason: '',
            };
            this.states.set(key, state);
        }
        return state;
    }
    event(state, type, at) {
        state.turn.lastEventAt = at;
        state.last.type = type;
        state.last.at = at;
    }
    turnStarted(sid, at = Date.now()) {
        const state = this.ensure(sid);
        state.phase = 'running';
        state.reason = '';
        state.turn.open = true;
        state.turn.startedAt = at;
        state.turn.lastEventAt = at;
        state.turn.lastStepAt = 0;
        state.turn.steps = 0;
        state.turn.openTurns += 1;
        state.turn.endedAt = 0;
        state.turn.endReason = '';
        state.quiet = { watchingSince: 0, lastSignalAt: at, sawChild: false, sawLongTool: false };
        state.retry = null;
        state.agentStatus = '';
        state.idleSince = 0;
        state.counters.turns += 1;
        state.counters.stalledMs = 0;
        this.event(state, 'turn/start', at);
    }
    stepStarted(sid, at = Date.now()) {
        const state = this.ensure(sid);
        state.turn.steps += 1;
        state.turn.lastStepAt = at;
        this.event(state, 'step/start', at);
        state.counters.stalledMs = 0;
        if (state.turn.open) {
            state.phase = 'running';
            state.reason = '';
            state.retry = null;
        }
        else if (state.phase === 'watching') {
            state.quiet.lastSignalAt = at;
        }
    }
    output(sid, at = Date.now()) {
        const existing = this.states.get(String(sid || 'default'));
        if (existing === undefined)
            return;
        this.event(existing, 'assistant/message', at);
        existing.retry = null;
        existing.counters.stalledMs = 0;
        if (existing.turn.open) {
            existing.phase = 'running';
            existing.reason = '';
        }
        else if (existing.phase === 'watching')
            existing.quiet.lastSignalAt = at;
    }
    toolCalled(sid, name, at = Date.now()) {
        const state = this.ensure(sid);
        const tool = String(name || '');
        state.last.tool = tool;
        this.event(state, 'tool/call', at);
        if (isLongRunningTool(tool)) {
            state.quiet.sawLongTool = true;
            if (!state.turn.open && state.phase === 'watching')
                state.quiet.lastSignalAt = at;
        }
        if (state.turn.open) {
            state.phase = 'running';
            state.reason = '';
            state.retry = null;
            state.counters.stalledMs = 0;
        }
    }
    toolFinished(sid, isError, at = Date.now()) {
        const state = this.states.get(String(sid || 'default'));
        if (state === undefined)
            return;
        if (isError)
            state.counters.toolErrors += 1;
        if (state.turn.open)
            state.turn.lastEventAt = at;
        else if (state.phase === 'watching')
            state.quiet.lastSignalAt = at;
    }
    childSignal(sid, at = Date.now()) {
        const state = this.ensure(sid);
        state.quiet.sawChild = true;
        state.quiet.lastSignalAt = at;
        state.last.type = 'subagent/descriptor';
        state.last.at = at;
        if (!state.turn.open && state.turn.endedAt > 0) {
            if (state.phase === 'ended') {
                state.phase = 'watching';
                state.quiet.watchingSince = state.quiet.watchingSince || state.turn.endedAt || at;
                state.turn.endReason = 'background-active';
            }
            if (state.phase === 'watching')
                state.quiet.lastSignalAt = at;
        }
    }
    /** Record a provider/budget retry wait; output or a later tool call clears it. */
    retrySignal(sid, info = {}, at = Date.now()) {
        const state = this.ensure(sid);
        const provider = String(info.provider || '');
        const code = String(info.code || (info.status === undefined ? '' : String(info.status)) || 'retry');
        const previous = state.retry;
        state.retry = { provider, attempts: (previous?.attempts ?? 0) + 1, since: previous?.since ?? at, code };
        this.event(state, 'assistant/retry', at);
        if (state.turn.open || state.turn.startedAt > 0) {
            state.phase = 'retrying';
            state.reason = 'retry-wait';
        }
    }
    agentStatus(sid, status, at = Date.now()) {
        const state = this.states.get(String(sid || 'default'));
        if (state === undefined)
            return;
        const normalized = String(status || 'idle');
        state.agentStatus = normalized;
        if (normalized === 'idle') {
            state.idleSince = at;
        }
        else {
            state.idleSince = 0;
            if (state.turn.open && state.phase === 'stalled') {
                state.phase = 'running';
                state.reason = '';
            }
        }
    }
    turnEnded(sid, at = Date.now()) {
        const state = this.ensure(sid);
        state.turn.open = false;
        state.turn.endedAt = at;
        state.turn.lastEventAt = at;
        state.agentStatus = '';
        state.idleSince = 0;
        state.retry = null;
        const bgOpen = state.quiet.sawChild || state.quiet.sawLongTool;
        if (bgOpen) {
            state.phase = 'watching';
            state.quiet.watchingSince = at;
            state.quiet.lastSignalAt = at;
            state.turn.endReason = 'background-active';
            state.reason = 'background-active';
            return { settled: false, bgOpen: true, reason: 'background-active' };
        }
        state.phase = 'ended';
        state.turn.endReason = 'settled';
        state.reason = 'settled';
        return { settled: true, bgOpen: false, reason: 'settled' };
    }
    noteEndReason(sid, reason) {
        const state = this.states.get(String(sid || 'default'));
        if (state === undefined)
            return;
        state.turn.endReason = String(reason || '');
    }
    remove(sid) { this.states.delete(String(sid || 'default')); }
    /** Evaluate time-based transitions. Only watching states can request task settlement. */
    tick(now = Date.now()) {
        const transitions = [];
        const endSessions = [];
        if (!this.config.enabled)
            return { transitions, endSessions };
        for (const state of this.states.values()) {
            const previous = state.phase;
            if (state.phase === 'watching') {
                const watched = Math.max(0, now - state.quiet.watchingSince);
                if (watched >= this.config.bgWatchMaxMs) {
                    state.phase = 'ended';
                    state.turn.open = false;
                    state.turn.endedAt = now;
                    state.turn.endReason = 'bg-timeout';
                    state.reason = 'bg-timeout';
                    state.counters.stalledMs = watched;
                    endSessions.push(state.sessionId);
                }
                else if (Math.max(0, now - state.quiet.lastSignalAt) >= this.config.quietGraceMs) {
                    state.phase = 'ended';
                    state.turn.open = false;
                    state.turn.endedAt = now;
                    state.turn.endReason = 'quiet';
                    state.reason = 'quiet';
                    state.counters.stalledMs = watched;
                    endSessions.push(state.sessionId);
                }
                else {
                    state.counters.stalledMs = watched;
                }
            }
            else if (state.turn.open) {
                if (state.retry !== null) {
                    state.phase = 'retrying';
                    state.reason = 'retry-wait';
                    state.counters.stalledMs = Math.max(0, now - state.retry.since);
                }
                else if (state.agentStatus === 'idle' && state.idleSince > 0 && now - state.idleSince >= this.config.idleStallMs) {
                    state.phase = 'stalled';
                    state.reason = 'agent-idle-turn-open';
                    state.counters.stalledMs = Math.max(0, now - state.turn.lastEventAt);
                }
                else if (now - state.turn.lastEventAt >= this.config.stallMs) {
                    state.phase = 'stalled';
                    state.reason = 'stream-silent';
                    state.counters.stalledMs = Math.max(0, now - state.turn.lastEventAt);
                }
                else if (state.phase === 'stalled') {
                    state.phase = 'running';
                    state.reason = '';
                    state.counters.stalledMs = 0;
                }
            }
            if (state.phase !== previous)
                transitions.push({ sessionId: state.sessionId, from: previous, to: state.phase, reason: state.reason });
        }
        return { transitions, endSessions };
    }
    /** Read-only copy of one session, or undefined when never observed. */
    snapshot(sid) {
        const state = this.states.get(String(sid || 'default'));
        if (state === undefined)
            return undefined;
        return {
            ...state,
            turn: { ...state.turn }, quiet: { ...state.quiet },
            retry: state.retry === null ? null : { ...state.retry },
            last: { ...state.last }, counters: { ...state.counters },
        };
    }
    listSnapshots() {
        const out = {};
        for (const sid of this.states.keys()) {
            const snap = this.snapshot(sid);
            if (snap !== undefined)
                out[sid] = snap;
        }
        return out;
    }
    /** Compact {phase, stalledMs} attached to board snapshots. */
    summary(sid, now = Date.now()) {
        const state = this.states.get(String(sid || 'default'));
        if (state === undefined)
            return { phase: 'idle', stalledMs: 0 };
        let stalledMs = 0;
        if (state.phase === 'watching')
            stalledMs = Math.max(0, now - state.quiet.watchingSince);
        else if (state.phase === 'stalled')
            stalledMs = state.counters.stalledMs || Math.max(0, now - state.turn.lastEventAt);
        else if (state.phase === 'retrying' && state.retry !== null)
            stalledMs = Math.max(0, now - state.retry.since);
        return { phase: state.phase, stalledMs };
    }
    /** Bounded factual context, no advice and no follow-up trigger. */
    context(sid, now = Date.now()) {
        if (!this.config.enabled)
            return '';
        const state = this.states.get(String(sid || 'default'));
        if (state === undefined || state.phase === 'idle' || (state.phase === 'ended' && state.turn.endReason === 'settled'))
            return '';
        const sec = (ms) => String(Math.max(0, Math.round(ms / 1000))) + 's';
        const parts = [
            '[监工事实] phase=' + state.phase,
            'turn=' + (state.turn.open ? 'open' : 'closed'),
            'steps=' + state.turn.steps,
            '最近事件=' + sec(now - state.turn.lastEventAt) + '前',
        ];
        if (state.turn.startedAt > 0)
            parts.push('本轮已过=' + sec(now - state.turn.startedAt));
        if (state.last.tool)
            parts.push('最近工具=' + state.last.tool);
        if (state.phase === 'watching') {
            const signals = (state.quiet.sawChild ? '子代理' : '') + (state.quiet.sawChild && state.quiet.sawLongTool ? '+' : '') + (state.quiet.sawLongTool ? '长工具' : '');
            parts.push('后台信号=' + (signals || 'none'));
            parts.push('后台已观察=' + sec(now - state.quiet.watchingSince));
            parts.push('静默=' + sec(now - state.quiet.lastSignalAt) + '/grace ' + sec(this.config.quietGraceMs));
            parts.push('观察上限=' + sec(this.config.bgWatchMaxMs));
            if (state.turn.endReason)
                parts.push('endReason=' + state.turn.endReason);
        }
        else if (state.phase === 'retrying' && state.retry !== null) {
            parts.push('重试 provider=' + (state.retry.provider || 'unknown'));
            parts.push('attempts=' + state.retry.attempts);
            parts.push('等待=' + sec(now - state.retry.since));
            if (state.retry.code)
                parts.push('code=' + state.retry.code);
        }
        else if (state.phase === 'stalled') {
            parts.push('停滞原因=' + (state.reason || 'unknown'));
            parts.push('静默=' + sec(now - state.turn.lastEventAt));
            if (state.agentStatus)
                parts.push('agentStatus=' + state.agentStatus);
            if (state.retry !== null)
                parts.push('重试等待attempts=' + state.retry.attempts);
        }
        else if (state.phase === 'running') {
            parts.push('状态=running');
        }
        const text = parts.join('; ');
        const max = this.config.sectionMaxChars;
        return text.length <= max ? text : text.slice(0, Math.max(0, max - 1)) + '…';
    }
}
export function createSupervisor(cfg) { return new Supervisor(cfg); }
