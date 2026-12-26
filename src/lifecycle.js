export async function mountMonitor(ctx, pkg, endpoint, ready) {
  // The namespace is a separate Cordis dependency created by $mount. Adding
  // it to the parent would prevent that parent from ever starting.
  const unmount = await ctx.remote.$mount({package: pkg, descriptors: [endpoint]});
  const panel = ctx.inject([`remote.${endpoint.namespace}`], ready);
  await panel;
  return async () => {
    await panel.dispose();
    await unmount();
  };
}

// Install the launcher only after its target exists. Slot injection disposes
// these in reverse order, including on temporary loss of the main declaration.
export function registerPanel(ctx, panel, t, Icon, components, config) {
  return ctx.slots.inject('main', function* () {
    const lifetime = new AbortController();
    const leave = () => {
      const layout = ctx.get('layout');
      if (layout?.panelInfo.getSnapshot().activePanelId === panel) layout.selectPanel(null);
    };
    const Dashboard = components(ctx, t, lifetime.signal, leave);
    yield ctx.slots.register({name: 'main', key: panel, locale: panel,
      inject: () => ({hooks: {monitorIp: config.ipAddress, monitorPort: config.port}})}, Dashboard);
    yield () => { lifetime.abort(); leave(); };
    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: panel, order: 26, label: () => t('title'), locale: panel,
    }, Icon));
  });
}

// Use the native settings write path, not the read-only monitoring RPC. Both
// fields share one revision so the server never sees half of an address edit.
export async function saveAddress(form, revision, {ipAddress, port}) {
  const before = form.getSnapshot();
  if (!before.writable || before.status !== 'ready' || revision == null) return 'notSaved';
  if (before.revision !== revision) return 'addressConflict';
  try {
    const ok = await form.mutate([
      {op: 'set', path: ['ipAddress'], value: ipAddress},
      {op: 'set', path: ['port'], value: port},
    ], revision);
    const after = form.getSnapshot();
    if (ok && after.status === 'ready' && after.value?.ipAddress === ipAddress && after.value?.port === port) return 'saved';
    return after.revision !== revision ? 'addressConflict' : 'notSaved';
  } catch { return 'notSaved'; }
}

export function registerSettings(ctx, pkg, panel, Settings) {
  ctx.inject(['configForms'], function radianceConnection(child) {
    const form = child.configForms.get(panel);
    child.slots.inject('plugins.bundle.config', () => child.slots.register({
      name: 'plugins.bundle.config', key: pkg, locale: panel,
      inject: () => ({hooks: {radianceConfig: form}, save: (revision, value) => saveAddress(form, revision, value)}),
    }, Settings));
  });
}
