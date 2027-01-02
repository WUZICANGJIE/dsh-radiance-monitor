function toolKind(definition) {
  for (let tool = definition; tool; tool = tool.origin) {
    if (tool.guidance?.section === 'tool:subagent') return 'start';
    if (tool.name === 'send_message') return 'message';
  }
}

function isRadiance(root) {
  return root?.model.current()?.provider === 'radiance';
}

function denial(limit) {
  const reason = limit === 0 ? 'Radiance subagents are disabled. Complete the work yourself.'
    : `Radiance subagent limit (${limit}) reached. Continue without starting another subagent.`;
  return {reason, info: {name: 'RadianceSubagentLimit', code: 'RADIANCE_SUBAGENT_LIMIT'}};
}

// An Agent can enter the registry before DSH publishes its activation.
function residentRoot(service, member) {
  try {
    return service?.rootOf(member);
  } catch (error) {
    if (error?.code !== 'UNAUTHORIZED') throw error;
  }
}

// A cold resume restores only the target, not its delegation ancestors.
async function creationRoot(ctx, service, header, signal) {
  const seen = new Set();
  while (header?.origin === 'subagent' && header.parentSession) {
    const id = header.parentSession;
    if (seen.has(id)) return;
    seen.add(id);
    const parent = ctx.get('agents')?.get(id);
    if (parent) {
      const root = residentRoot(service, parent);
      if (root) return root;
      header = parent.session?.header;
      if (header) continue;
    }
    try {
      header = (await ctx.get('sessionPersistence')?.stat(id, {signal}))?.header;
    } catch {
      signal?.throwIfAborted();
      return; // No verified Radiance root; leave the decision to DSH.
    }
  }
}

export function installSubagentLimit(ctx, getLimit) {
  ctx.tools?.guard(exec => {
    if (getLimit() !== 0 || !exec.agent || toolKind(exec.definition) !== 'start') return;
    const root = ctx.get('subagents')?.rootOf(exec.agent);
    if (isRadiance(root)) return denial(0);
  });

  // selectModel restores an Agent without reserving a slot or emitting
  // subagent/start. Count only published executions still in agents.list():
  // disposal removes that exact instance even if the same ID is restored.
  const published = new WeakMap();
  function record(member) {
    if (!member) return;
    const root = residentRoot(ctx.get('subagents'), member);
    if (root && root !== member) published.set(member, root);
  }
  ctx.on('subagent/start', ({local, id}) => {
    if (local) record(ctx.get('agents')?.get(id));
  });
  // Hot installation gets no replay. An idle Agent may be maintenance.
  for (const member of ctx.get('agents')?.list() ?? []) {
    if (member.status === 'running' && member.session.header.origin === 'subagent') record(member);
  }

  // A message target may settle between lookup and delivery. At agent/created
  // a new execution has reserved its slot but is not yet published.
  ctx.on('agent/created', async ({agent, source, signal}) => {
    if ((source !== 'startup' && source !== 'resume') || getLimit() === null) return;
    const header = agent.session.header;
    if (header.origin !== 'subagent') return;
    const service = ctx.get('subagents');
    if (!service) return;
    const root = await creationRoot(ctx, service, header, signal);
    const limit = getLimit();
    if (limit === null || !isRadiance(root)) return;
    const {running} = service.capacityOf(root);
    if (running <= limit) return;
    if (source === 'resume') {
      let existing = 0;
      for (const member of ctx.get('agents').list()) {
        if (published.get(member) === root) existing++;
      }
      if (existing === running) return; // No new reservation: maintenance only.
    }
    throw new Error(denial(limit).reason);
  });

  function fullLimit(service, root) {
    const limit = getLimit();
    if (limit === null || !isRadiance(root)) return null;
    return service.capacityOf(root).running >= limit ? limit : null;
  }

  // DSH returns the activation receipt without awaiting the child's result.
  // Serialize only until the native pool reflects the start (or its rollback).
  const starts = new WeakMap();
  ctx.on('tools/execute', async (exec, next) => {
    if (getLimit() === null || !exec.agent) return next();
    const kind = toolKind(exec.definition);
    if (!kind) return next();
    if (kind === 'message' && exec.arguments.agent === 'lead') return next();
    const service = ctx.get('subagents');
    const root = service?.rootOf(exec.agent);
    if (!isRadiance(root)) return next();

    const previous = starts.get(root);
    const turn = Promise.withResolvers();
    starts.set(root, turn.promise);
    try {
      if (previous) await previous;
      exec.signal.throwIfAborted();
      let limit = fullLimit(service, root);
      if (limit !== null && kind === 'message') {
        // Only a cold target reserves another slot. Let DSH authorize delivery.
        const id = await service.resolveName(exec.agent, exec.arguments.agent, exec.signal);
        if (id === root.id || ctx.get('agents')?.get(id)) return await next();
        limit = fullLimit(service, root);
      }
      if (limit === null) return await next();
      const {reason, info} = denial(limit);
      return {isError: true, error: {message: reason, info}, content: [{type: 'text', text: `Error: ${reason}`}]};
    } finally {
      turn.resolve();
      if (starts.get(root) === turn.promise) starts.delete(root);
    }
  });
}
