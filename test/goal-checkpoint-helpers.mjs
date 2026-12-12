export async function goalCmd(h, input) {
  const result = await h.commandMap.get('progress-goal').handler({ agent: h.agent, rawInput: input })
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r))
  return result
}
export async function preStep(h, message) {
  const hook = h.agentHooks.find((x) => x.type === 'agent/pre-step')
  return hook.handler({ turn: 1, step: 1, messages: [message] }, async () => ({ kind: 'enter', messages: [message] }))
}
export async function startRound(h) {
  const message = h.claim(h.inbox.nextTurn[0])
  h.emit('turn/start', { turn: 1 })
  await preStep(h, message)
}
export function steps(h, n) {
  for (let i = 0; i < n; i++) {
    h.emit('step/start', { turn: 1, step: i + 1 })
    h.emit('tool/call', { name: 'shell', arguments: { command: 'true' } })
  }
}
export function checkpoint(h) { return h.contexts.get('progress-union-goal-checkpoint')() }
