import type { EngineInterface, On } from 'claude-code';
import {
  DEFAULT_MODEL_FIELD, DEFAULT_RECIPE, DISABLED_RECIPE, RECIPE_FIELD,
} from './constants.ts';
import { mergeExtraBody } from './extra-body.ts';
import { isRoutingEnabled } from './routing-state.ts';

// Writes the launch's smart-router recipe into `CLAUDE_CODE_EXTRA_BODY`, which Claude's security
// default reserves to policy-tier mods and denies to the user-tier session mod. ug installs it
// beside ug-headers as the organization's mod and lists it with it in the managed prepend tier.
// A `/smart-router` toggle lands in the environment during its command, and this mod re-reads
// the flags on every turn step, so the next request carries it whatever the order of the mods.
// Only the recipe and `default_model` body fields are managed; legacy routes omit the recipe.
// A session that carries only the default-model marker never routed, so a caller's recipe
// field stays; a route that cannot be read in time drops only the recipe adjustment.
// The mod also tags Claude's entrypoint for published configurations.

// Preserve Claude's entrypoint for gateway interaction-mode parsing.
export function withEntrypoint(headers: string | undefined, interactive: boolean | undefined, runningVersion?: string): string | undefined {
  if (headers === undefined || typeof interactive !== 'boolean') return undefined;
  const lines = headers.split(/\r?\n/);
  const index = lines.findIndex((line) => /^user-agent\s*:/i.test(line));
  if (index < 0) return undefined;
  const value = lines[index].slice(lines[index].indexOf(':') + 1).trim();
  const configuredVersion = /^ucode\/\S+ claude\/(unknown|\d[A-Za-z0-9._+-]*)(?=\s|$)/.exec(value)?.[1];
  if (!configuredVersion) return undefined;
  const owned = /(?:^|\s)claude-code\/\S+ \(external, (?:cli|sdk-cli)\)(?=\s|$)/.exec(value);
  const remaining = owned ? value.slice(0, owned.index) + value.slice(owned.index + owned[0].length) : value;
  if (/(?:^|\s)claude-(?:cli|code)\//i.test(remaining)) return undefined;
  const validVersion = /^\d[A-Za-z0-9._+-]*$/;
  const version = [runningVersion, configuredVersion].find((v) => v !== undefined && validVersion.test(v));
  if (!version) return undefined;
  const token = `claude-code/${version} (external, ${interactive ? 'cli' : 'sdk-cli'})`;
  const insertAt = /\s+\([^()]*;[^()]*\)$/.exec(value)?.index ?? value.length;
  const tagged = owned
    ? `${value.slice(0, owned.index)} ${token}${value.slice(owned.index + owned[0].length)}`
    : `${value.slice(0, insertAt)} ${token}${value.slice(insertAt)}`;
  if (tagged === value) return undefined;
  lines[index] = `User-Agent: ${tagged}`;
  return lines.join(headers.includes('\r\n') ? '\r\n' : '\n');
}

async function applyEntrypoint($: EngineInterface, interactive: boolean | undefined, version: string | undefined): Promise<void> {
  try {
    const headers = await $.env.get('ANTHROPIC_CUSTOM_HEADERS');
    const tagged = withEntrypoint(headers, interactive, version);
    if (tagged !== undefined) await $.env.set('ANTHROPIC_CUSTOM_HEADERS', tagged);
  } catch {
    // Attribution is best-effort; never block the recipe or the turn.
  }
}

const ROUTE_READ_DEADLINE_MS = 5000;
const GATE_WAIT_MS = 30000;

// The route read only picks the recipe field, so a failed or stalled read never blocks a request.
async function bounded<T>($: EngineInterface, read: () => Promise<T>): Promise<T | undefined> {
  let timer: { cancel: () => void } | undefined;
  try {
    const deadline = new Promise<undefined>((resolve) => {
      timer = $.clock.after(ROUTE_READ_DEADLINE_MS, () => resolve(undefined));
    });
    return await Promise.race([Promise.resolve().then(read), deadline]);
  } catch {
    return undefined;
  } finally {
    timer?.cancel();
  }
}

// `CLAUDE_CODE_EXTRA_BODY` is process-wide, so parallel steps on different routes would overwrite
// each other's body before their requests are built. A step that must rewrite the body waits until
// in-flight steps of the other route have received their first chunk (the request is built by then).
class RequestGate {
  private readonly building = new Map<string, number>();
  private waiters: Array<() => void> = [];

  private wake(): void {
    for (const resolve of this.waiters.splice(0)) resolve();
  }

  async enter(
    after: (ms: number, fire: () => void) => { cancel: () => void },
    route: string,
  ): Promise<{ release: () => void; contended: boolean }> {
    let expired = false;
    const deadline = after(GATE_WAIT_MS, () => { expired = true; this.wake(); });
    while (!expired && [...this.building].some(([other, count]) => other !== route && count > 0)) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    deadline.cancel();
    // Expiry is fail-soft: the caller continues without a recipe while the other
    // route remains active.
    const contended = expired && [...this.building].some(([other, count]) => other !== route && count > 0);
    this.building.set(route, (this.building.get(route) ?? 0) + 1);
    let released = false;
    return {
      contended,
      release: () => {
        if (released) return;
        released = true;
        this.building.set(route, this.building.get(route)! - 1);
        this.wake();
      },
    };
  }
}

async function routingFlags($: EngineInterface): Promise<Record<string, unknown> | null> {
  // Claude's capability scanner requires literal environment-variable names.
  const environment: Record<string, unknown> = {
    ENABLE_SMART_ROUTING_V2: await $.env.get('ENABLE_SMART_ROUTING_V2'),
    ENABLE_SMART_ROUTING_SUBAGENT_ONLY: await $.env.get('ENABLE_SMART_ROUTING_SUBAGENT_ONLY'),
  };
  // No routing flags in the environment: not a ug-routed launch, so the body is not ours.
  if (!Object.values(environment).some((value) => typeof value === 'string')) return null;
  const sessionFile = await $.env.get('UCODE_SESSION_ENV_FILE');
  if (sessionFile) {
    try {
      const controls = JSON.parse(await $.fs.read(sessionFile));
      for (const key of Object.keys(environment)) {
        if (typeof controls?.[key] === 'string') environment[key] = controls[key];
      }
      if (sessionFile.endsWith('.cowork.json')) {
        environment.ENABLE_SMART_ROUTING_SUBAGENT_ONLY = controls?.ENABLE_SMART_ROUTING_SUBAGENT_ONLY === '1' ? '1' : '0';
      }
    } catch {
      if (sessionFile.endsWith('.cowork.json')) {
        environment.ENABLE_SMART_ROUTING_SUBAGENT_ONLY = '0';
      }
      // Match the routing hooks' inherited-environment fallback for unreadable controls.
    }
  }
  if (sessionFile?.endsWith('.cowork.json')) environment.ENABLE_SMART_ROUTING_V2 = '0';
  return environment;
}

async function isCowork($: EngineInterface): Promise<boolean> {
  return (await $.env.get('UCODE_SESSION_ENV_FILE'))?.endsWith('.cowork.json') === true;
}

async function childStateKey($: EngineInterface, agentId: string): Promise<string> {
  return `cowork:${await $.session.id()}:${agentId}`;
}

async function apply(
  $: EngineInterface,
  flags?: Record<string, unknown> | null,
  recordDisabledRecipe = false,
  model?: string,
  enterRoute?: (route: string) => Promise<boolean>,
): Promise<void> {
  if (flags === undefined) flags = await routingFlags($);
  const rawDefaultModel = await $.env.get('UG_CLAUDE_DEFAULT_MODEL');
  const defaultModel = typeof rawDefaultModel === 'string' ? rawDefaultModel.trim() : '';
  if (flags === null && !defaultModel) return;
  const selected = model ?? await bounded($, () => $.session.model());
  const settings = await bounded($, () => $.settings.read());
  const headers = await $.env.get('ANTHROPIC_CUSTOM_HEADERS').catch(() => undefined);
  const provider = /^\s*databricks-model-provider-service\s*:\s*([^\r\n]+)$/im.exec(headers ?? '')?.[1].trim();
  // undefined: the route is unknown, so the recipe is neither added nor removed.
  let legacy: boolean | undefined;
  if (provider) {
    const parts = provider.split('.', 3);
    legacy = provider.startsWith('databricks-') || parts.length < 3 || parts.some(part => !part);
  } else if (typeof selected === 'string' && settings && typeof settings === 'object') {
    const override = settings.modelOverrides?.[selected];
    const route = typeof override === 'string' && override ? override : selected;
    const parts = route.split('.', 3);
    legacy = route.startsWith('databricks-') || parts.length < 3 || parts.some(part => !part);
  }
  let contended = false;
  // The process body may change while a route waits, so read it only after entering the gate.
  if (enterRoute && (flags !== null || defaultModel)) {
    contended = await enterRoute(legacy === undefined ? 'unknown' : legacy ? 'legacy' : 'uc');
  }
  const current = await $.env.get('CLAUDE_CODE_EXTRA_BODY');
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = current ? JSON.parse(current) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    body = parsed as Record<string, unknown>;
  } catch {
    return; // A caller body that is not a JSON object is left alone.
  }
  // The recipe: a routed session carries one, a disabled session only rewrites one already
  // there, and a body ug never routed gains none. `flags !== null` is checked directly so
  // strict TypeScript narrows `flags` past its reassignment above.
  // A timed-out cross-route step falls back to no recipe while the body is shared.
  let recipe: string | undefined;
  if (!contended && legacy === false && flags !== null && isRoutingEnabled(flags)) {
    const configured = await $.env.get('SMART_ROUTER_NAME');
    recipe = typeof configured === 'string' && configured.trim() ? configured : DEFAULT_RECIPE;
  } else if (!contended && legacy === false && flags !== null && recordDisabledRecipe) {
    // Explicit task controls record off even when a settings reload dropped the recipe field;
    // a session carrying only the marker never routed, so nothing is recorded for it.
    recipe = DISABLED_RECIPE;
  } else if (!contended && legacy === false && flags !== null && RECIPE_FIELD in body) {
    recipe = DISABLED_RECIPE;
  }
  // An empty marker sets nothing, so a caller's `default_model` stays.
  const fields: Record<string, unknown> = {};
  if (recipe !== undefined && body[RECIPE_FIELD] !== recipe) fields[RECIPE_FIELD] = recipe;
  if (defaultModel && body[DEFAULT_MODEL_FIELD] !== defaultModel) fields[DEFAULT_MODEL_FIELD] = defaultModel;
  // Nothing added or removed leaves the caller's body byte-identical.
  const removeRecipe = flags !== null && (legacy === true || contended) && RECIPE_FIELD in body;
  if (Object.keys(fields).length === 0 && !removeRecipe) return;
  if (removeRecipe) delete body[RECIPE_FIELD];
  const merged = mergeExtraBody(removeRecipe ? JSON.stringify(body) : current, fields);
  if (merged !== current) await $.env.set('CLAUDE_CODE_EXTRA_BODY', merged);
}

export function register(on: On): void {
  const mainTurns = new Map<string, Record<string, unknown>>();
  const children = new Map<string, Record<string, unknown>>();
  let currentMainTurn: string | undefined;
  let coworkInitialized = false;
  let interactive: boolean | undefined;
  let runningVersion: string | undefined;
  const gate = new RequestGate();
  on('env.set', {name: 'SMART_ROUTER_NAME'}, async ($, e, next) => {
    const result = await next(e);
    // Cowork can load its module after session.start and after the policy's first turn.step.
    if (!coworkInitialized && await isCowork($)) {
      const flags = await routingFlags($);
      if (flags) {
        if (currentMainTurn) mainTurns.set(currentMainTurn, flags);
        let release = () => {};
        const enterRoute = async (route: string) => {
          const entered = await gate.enter((ms, fire) => $.clock.after(ms, fire), route);
          release = entered.release;
          return entered.contended;
        };
        try {
          await apply($, flags, true, undefined, enterRoute);
          coworkInitialized = true;
        } finally {
          release();
        }
      }
    }
    return result;
  });
  on('agent.spawn', async ($, e, next) => {
    if (!await isCowork($)) return next(e);
    const flags = await routingFlags($);
    const result = await next(e);
    if (flags && result.agentId && !result.deny && !e.resume) {
      children.set(result.agentId, flags);
      await $.store.set(await childStateKey($, result.agentId), flags).catch(() => undefined);
    }
    return result;
  });

  on('session.start', async ($, e, next) => {
    interactive = typeof e.isInteractive === 'boolean' ? e.isInteractive : undefined;
    try {
      runningVersion = (await $.session.version()).version;
    } catch {
      runningVersion = undefined;
    }
    await applyEntrypoint($, interactive, runningVersion);
    await apply($);
    return next(e);
  });
  // Claude rebuilds its client per request and a settings reload resets the variable, so add the
  // recipe again before each one.
  on('turn.step', async function* ($, e, next) {
    let release = () => {};
    const enterRoute = async (route: string) => {
      const entered = await gate.enter((ms, fire) => $.clock.after(ms, fire), route);
      release = entered.release;
      return entered.contended;
    };
    try {
      await applyEntrypoint($, interactive, runningVersion);
      if (!e.agentId) currentMainTurn = e.turnId;
      if (await isCowork($)) {
        coworkInitialized = true;
        const states = e.agentId ? children : mainTurns;
        const key = e.agentId ?? e.turnId;
        let flags = states.get(key);
        if (!flags && e.agentId) {
          const saved = await $.store.get(await childStateKey($, e.agentId)).catch(() => undefined);
          if (saved && typeof saved === 'object' && !Array.isArray(saved)) flags = saved as Record<string, unknown>;
        }
        if (!flags) {
          flags = await routingFlags($) ?? undefined;
          if (flags && e.agentId) await $.store.set(await childStateKey($, e.agentId), flags).catch(() => undefined);
        }
        if (flags) states.set(key, flags);
        if (!e.agentId && states.size > 128) states.delete(states.keys().next().value!);
        await apply($, flags ?? null, true, e.model, enterRoute);
      } else {
        await apply($, undefined, false, e.model, enterRoute);
      }
      const stream = next(e);
      // The request is built before the first chunk arrives; releasing there frees the other route.
      const firstChunkReleases = {
        [Symbol.asyncIterator]() { return this; },
        next: async (value?: unknown) => { try { return await stream.next(value as never); } finally { release(); } },
        return: async (value?: unknown) => { release(); return stream.return(value as never); },
        throw: async (error?: unknown) => { release(); return stream.throw(error); },
      };
      return yield* firstChunkReleases;
    } finally {
      release();
    }
  });
  on('session.end', ($, e, next) => {
    mainTurns.clear();
    children.clear();
    currentMainTurn = undefined;
    coworkInitialized = false;
    return next(e);
  });
}
