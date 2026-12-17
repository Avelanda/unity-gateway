import type { On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';
import { DEFAULT_MODEL_FIELD, RECIPE_FIELD } from '../hooks/constants.ts';
import { register, withEntrypoint } from '../hooks/register.ts';

const start = { surface: 'terminal', isInteractive: true, cwd: '/work' } as const;
const body = '{"caller_field":"keep"}';
const routed = { ENABLE_SMART_ROUTING_V2: '0', ENABLE_SMART_ROUTING_SUBAGENT_ONLY: '1' };

// The mock clock every setup registers, for tests that advance a deadline.
let clock: ReturnType<typeof mock.clock>;

function setup(on: On, env: Record<string, string | undefined>, version = '2.1.290', routeReads = true) {
  clock = mock.clock(on);
  on('session.version', () => ({ value: { version } }));
  if (routeReads) {
    on('session.model', () => ({ value: env.ANTHROPIC_MODEL ?? 'system.ai.claude-opus-4-8' }));
    on('settings.read', () => ({ value: {} }));
  }
  on('env.get', ($, e) => ({ value: env[e.name] }));
  on('env.set', ($, e) => { env[e.name] = e.value; return { value: undefined }; });
  on('session.start', ($, e) => ({ cwd: e.cwd }));
  return env;
}

// The one-chunk turn the gated tests step through, with the stream's recorded expectations.
const turn = (on: On) => {
  const event = { turnId: 'parent', index: 0, model: 'system.ai.claude-opus-4-8', messageCount: 1 } as const;
  const chunk = { kind: 'text', index: 0, text: 'Answer' } as const;
  const result = {
    turnId: event.turnId, index: event.index, answer: chunk.text, toolUses: [],
    stopReason: 'end_turn', usage: null,
  } as const;
  on('turn.step', async function* () { yield chunk; return result; });
  return { event, chunk, result };
};

async function stepTurn(
  stream: AsyncGenerator<unknown, unknown>,
  chunk: unknown,
  result: unknown,
) {
  expect(await stream.next()).toEqual({ done: false, value: chunk });
  expect(await stream.next()).toEqual({ done: true, value: result });
}

test('a non-ug launch keeps its request body', async ($, on) => {
  const env = setup(on, { SMART_ROUTER_NAME: 'task_v3', CLAUDE_CODE_EXTRA_BODY: body });
  await $.session.start(start);
  expect(env.CLAUDE_CODE_EXTRA_BODY).toBe(body);
});

test('a never-routed body does not gain a disabled recipe', async ($, on) => {
  const env = setup(on, { ...routed, ENABLE_SMART_ROUTING_SUBAGENT_ONLY: '0', CLAUDE_CODE_EXTRA_BODY: body });
  await $.session.start(start);
  expect(env.CLAUDE_CODE_EXTRA_BODY).toBe(body);
});

test('a non-routed ug launch gains the model field but no recipe', async ($, on) => {
  // No routing flags at all: the default-model marker alone says ug launched this session,
  // and the report needs no opt-in.
  const env = setup(on, {
    UG_CLAUDE_DEFAULT_MODEL: 'system.ai.claude-opus-5-5',
    CLAUDE_CODE_EXTRA_BODY: body,
  });
  await $.session.start(start);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({
    caller_field: 'keep', [DEFAULT_MODEL_FIELD]: 'system.ai.claude-opus-5-5',
  });
});

test('invalid and non-object bodies are left alone', async ($, on) => {
  const env = setup(on, { ...routed });
  for (const value of ['not json', '[]', 'null']) {
    env.CLAUDE_CODE_EXTRA_BODY = value;
    await $.session.start(start);
    expect(env.CLAUDE_CODE_EXTRA_BODY).toBe(value);
  }
});

test('the default recipe preserves caller fields', async ($, on) => {
  const env = setup(on, { ...routed, CLAUDE_CODE_EXTRA_BODY: body });
  await $.session.start(start);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({ caller_field: 'keep', [RECIPE_FIELD]: 'stable' });
});

test('legacy model routes remove stale recipe fields before launch and every request', async ($, on) => {
  const env = setup(on, { ...routed, ANTHROPIC_MODEL: 'databricks-claude-opus-4-8',
    SMART_ROUTER_NAME: 'task_v3', CLAUDE_CODE_EXTRA_BODY: '{"caller_field":"keep","smart_router_recipe_name":"stale"}' });
  on('turn.step', async function* ($, e) {
    return {turnId: e.turnId, index: e.index, answer: 'Done', toolUses: [], stopReason: 'end_turn', usage: null};
  });
  await $.session.start(start);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({caller_field: 'keep'});
  // The request's model, not the session's root model, selects the gateway pipeline.
  for (const [model, recipe] of [
    ['system.ai.claude-opus-4-8', 'task_v3'],
    ['databricks-claude-opus-4-8', undefined],
    ['databricks-claude-opus-4.8.0', undefined],
    ['custom.schema.endpoint', 'task_v3'],
    ['claude-opus-4-8', undefined],
    ['catalog..endpoint', undefined],
    ['catalog.schema.endpoint.extra', 'task_v3'],
    ['system.ai.claude-opus-4-8[1m]', 'task_v3'],
  ] as const) {
    env.CLAUDE_CODE_EXTRA_BODY = '{"caller_field":"keep","smart_router_recipe_name":"stale"}';
    const stream = $.turn.step({turnId: model, agentId: 'child', index: 0, model, messageCount: 1});
    await stream.next();
    expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual(recipe === undefined
      ? {caller_field: 'keep'} : {caller_field: 'keep', smart_router_recipe_name: recipe});
  }
});

test('a marker-only session keeps a caller-owned recipe field on legacy models', async ($, on) => {
  const caller = '{"caller_field":"keep","smart_router_recipe_name":"caller"}';
  const env = setup(on, { ANTHROPIC_MODEL: 'databricks-claude-opus-4-8',
    UG_CLAUDE_DEFAULT_MODEL: 'system.ai.claude-opus-5-5', CLAUDE_CODE_EXTRA_BODY: caller });
  await $.session.start(start);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({
    caller_field: 'keep', smart_router_recipe_name: 'caller', [DEFAULT_MODEL_FIELD]: 'system.ai.claude-opus-5-5',
  });
});

test('a rejecting route read drops only the recipe adjustment', async ($, on) => {
  const env = setup(on, { ...routed, SMART_ROUTER_NAME: 'task_v3', UG_CLAUDE_DEFAULT_MODEL: 'system.ai.claude-opus-5-5',
    CLAUDE_CODE_EXTRA_BODY: body }, undefined, false);
  on('settings.read', () => { throw new Error('settings unreadable'); });
  on('session.model', () => { throw new Error('model unreadable'); });
  const { event, chunk, result } = turn(on);
  await $.session.start(start);
  await stepTurn($.turn.step({ ...event, model: undefined as never }), chunk, result);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({ caller_field: 'keep', [DEFAULT_MODEL_FIELD]: 'system.ai.claude-opus-5-5' });
});

test('a stalled route read is cut off at its deadline', async ($, on) => {
  const env = setup(on, { ...routed, SMART_ROUTER_NAME: 'task_v3', UG_CLAUDE_DEFAULT_MODEL: 'system.ai.claude-opus-5-5',
    CLAUDE_CODE_EXTRA_BODY: body }, undefined, false);
  on('session.model', () => ({ value: 'system.ai.claude-opus-4-8' }));
  on('settings.read', () => new Promise(() => {}));
  const started = $.session.start(start);
  await clock.advance(5000);
  await started;
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({ caller_field: 'keep', [DEFAULT_MODEL_FIELD]: 'system.ai.claude-opus-5-5' });
});

test('parallel route timeout uses a no-recipe fallback without losing requests', async ($, on) => {
  const env = setup(on, { ...routed, SMART_ROUTER_NAME: 'task_v3', CLAUDE_CODE_EXTRA_BODY: body });
  const seen: Record<string, string | undefined> = {};
  let allowDispatch!: () => void;
  const dispatch = new Promise<void>((resolve) => { allowDispatch = resolve; });
  let signalLegacyStarted!: () => void;
  const legacyStarted = new Promise<void>((resolve) => { signalLegacyStarted = resolve; });
  let signalUcStarted!: () => void;
  const ucStarted = new Promise<void>((resolve) => { signalUcStarted = resolve; });
  let ucEntered = false;
  on('turn.step', async function* (_$, e) {
    if (e.turnId === 'legacy') {
      signalLegacyStarted();
    } else if (e.turnId === 'uc') {
      ucEntered = true;
      signalUcStarted();
    }
    await dispatch;
    // Both requests read the body only after the test releases the delayed dispatch.
    seen[e.turnId] = env.CLAUDE_CODE_EXTRA_BODY;
    yield { kind: 'text', index: 0, text: 'x' } as const;
    return { turnId: e.turnId, index: e.index, answer: 'x', toolUses: [], stopReason: 'end_turn', usage: null } as const;
  });
  const step = (turnId: string, model: string) => $.turn.step({ turnId, agentId: turnId, index: 0, model, messageCount: 1 });
  const legacy = step('legacy', 'databricks-claude-opus-4-8');
  const legacyFirst = legacy.next();
  await legacyStarted;
  const uc = step('uc', 'system.ai.claude-opus-4-8');
  const ucFirst = uc.next();
  await clock.advance(0);
  expect(ucEntered).toBe(false);
  env.CLAUDE_CODE_EXTRA_BODY = '{"caller_field":"latest","smart_router_recipe_name":"stale"}';
  await clock.advance(30_000);
  expect(ucEntered).toBe(true);
  await ucStarted;
  expect(env.CLAUDE_CODE_EXTRA_BODY).toBe('{"caller_field":"latest"}');
  allowDispatch();
  expect(await legacyFirst).toEqual({ done: false, value: { kind: 'text', index: 0, text: 'x' } });
  expect(await ucFirst).toEqual({ done: false, value: { kind: 'text', index: 0, text: 'x' } });
  await legacy.next();
  await uc.next();
  expect(JSON.parse(seen.legacy!)).toEqual({ caller_field: 'latest' });
  expect(JSON.parse(seen.uc!)).toEqual({ caller_field: 'latest' });

  const nextUc = step('uc-after-timeout', 'system.ai.claude-opus-4-8');
  await nextUc.next();
  await nextUc.next();
  expect(JSON.parse(seen['uc-after-timeout']!)).toEqual({ caller_field: 'latest', [RECIPE_FIELD]: 'task_v3' });
});

test('late Cowork recipe initialization waits for an in-flight legacy request', async () => {
  const handlers: { envSet?: any; turnStep?: any } = {};
  const capture = ((event: string, filter: any, handler: any) => {
    const registered = handler ?? filter;
    if (event === 'env.set' && filter?.name === 'SMART_ROUTER_NAME') handlers.envSet = registered;
    if (event === 'turn.step') handlers.turnStep = registered;
  }) as On;
  register(capture);

  const env: Record<string, string | undefined> = {
    ...routed, SMART_ROUTER_NAME: 'task_v3', UCODE_SESSION_ENV_FILE: '/session/env.json',
    CLAUDE_CODE_EXTRA_BODY: '{"caller_field":"keep","smart_router_recipe_name":"stale"}',
  };
  const bodyWrites: string[] = [];
  let gateWaits = 0;
  let signalCoworkHeaders!: () => void;
  const coworkHeadersRead = new Promise<void>((resolve) => { signalCoworkHeaders = resolve; });
  const engine = {
    env: {
      get: async (name: string) => {
        if (name === 'ANTHROPIC_CUSTOM_HEADERS' && env.UCODE_SESSION_ENV_FILE?.endsWith('.cowork.json')) {
          signalCoworkHeaders();
        }
        return env[name];
      },
      set: async (name: string, value: string) => {
        env[name] = value;
        if (name === 'CLAUDE_CODE_EXTRA_BODY') bodyWrites.push(value);
      },
    },
    session: { model: async () => 'system.ai.claude-opus-4-8' },
    settings: { read: async () => ({}) },
    fs: {
      read: async (path: string) => path.endsWith('.cowork.json')
        ? JSON.stringify({ ENABLE_SMART_ROUTING_SUBAGENT_ONLY: '1' }) : '{}',
    },
    clock: {
      after: (ms: number, _fire: () => void) => {
        if (ms === 30_000) gateWaits += 1;
        return { cancel() {} };
      },
    },
  };
  expect(handlers.envSet).toBeDefined();
  expect(handlers.turnStep).toBeDefined();

  let allowDispatch!: () => void;
  const dispatch = new Promise<void>((resolve) => { allowDispatch = resolve; });
  let signalTurnNext!: () => void;
  const turnNext = new Promise<void>((resolve) => { signalTurnNext = resolve; });
  let legacyBody: string | undefined;
  const event = { turnId: 'legacy', index: 0, model: 'databricks-claude-opus-4-8', messageCount: 1 };
  const chunk = { kind: 'text', index: 0, text: 'x' } as const;
  const result = { turnId: event.turnId, index: event.index, answer: 'x', toolUses: [], stopReason: 'end_turn', usage: null } as const;
  const legacy = handlers.turnStep(engine, event, () => {
    signalTurnNext();
    return (async function* () {
      await dispatch;
      legacyBody = env.CLAUDE_CODE_EXTRA_BODY;
      yield chunk;
      return result;
    })();
  });
  const legacyFirst = legacy.next();
  await turnNext;
  expect(bodyWrites).toEqual(['{"caller_field":"keep"}']);

  // Exercise the registered native env.set hook with its supported event context.
  env.UCODE_SESSION_ENV_FILE = '/session/controls.cowork.json';
  let recipeSetFinished = false;
  const recipeSet = handlers.envSet(engine, { name: 'SMART_ROUTER_NAME', value: 'task_v3' }, async (e: any) => {
    env[e.name] = e.value;
    return { value: undefined };
  }).then(() => { recipeSetFinished = true; });
  await coworkHeadersRead;
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
  expect(gateWaits).toBe(2);
  expect(recipeSetFinished).toBe(false);
  expect(bodyWrites).toHaveLength(1);
  expect(env.CLAUDE_CODE_EXTRA_BODY).toBe('{"caller_field":"keep"}');

  allowDispatch();
  expect(await legacyFirst).toEqual({ done: false, value: chunk });
  await legacy.next();
  await recipeSet;
  expect(legacyBody).toBe('{"caller_field":"keep"}');
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({ caller_field: 'keep', [RECIPE_FIELD]: 'task_v3' });
});

test('a failed body write releases the route gate for the next request', async ($, on) => {
  const env: Record<string, string | undefined> = {
    ...routed, SMART_ROUTER_NAME: 'task_v3', CLAUDE_CODE_EXTRA_BODY: body,
  };
  clock = mock.clock(on);
  on('session.version', () => ({ value: { version: '2.1.290' } }));
  on('session.model', () => ({ value: 'system.ai.claude-opus-4-8' }));
  on('settings.read', () => ({ value: {} }));
  on('env.get', ($, e) => ({ value: env[e.name] }));
  let failBodyWrite = false;
  on('env.set', (_$, e) => {
    if (failBodyWrite && e.name === 'CLAUDE_CODE_EXTRA_BODY') {
      failBodyWrite = false;
      throw new Error('body write failed');
    }
    env[e.name] = e.value;
    return { value: undefined };
  });
  on('session.start', ($, e) => ({ cwd: e.cwd }));
  let ucStarted = false;
  on('turn.step', async function* ($, e) {
    if (e.turnId === 'uc') ucStarted = true;
    yield { kind: 'text', index: 0, text: 'x' } as const;
    return { turnId: e.turnId, index: e.index, answer: 'x', toolUses: [], stopReason: 'end_turn', usage: null } as const;
  });
  await $.session.start(start);
  env.CLAUDE_CODE_EXTRA_BODY = '{"caller_field":"keep","smart_router_recipe_name":"stale"}';
  failBodyWrite = true;
  const failed = $.turn.step({ turnId: 'legacy', agentId: 'legacy', index: 0,
    model: 'databricks-claude-opus-4-8', messageCount: 1 });
  // Claude skips a failed hook and continues the native turn.
  expect((await failed.next()).value).toEqual({ kind: 'text', index: 0, text: 'x' });
  expect(failBodyWrite).toBe(false);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)[RECIPE_FIELD]).toBe('stale');

  const next = $.turn.step({ turnId: 'uc', agentId: 'uc', index: 0,
    model: 'system.ai.claude-opus-4-8', messageCount: 1 });
  // A leaked gate cannot make progress while its mock deadline is frozen.
  await next.next();
  expect(ucStarted).toBe(true);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)[RECIPE_FIELD]).toBe('task_v3');
});

test('a provider-service header keeps attribution for its bare upstream model', async ($, on) => {
  const env = setup(on, {...routed, ANTHROPIC_MODEL: 'claude-opus-4-8', SMART_ROUTER_NAME: 'task_v3',
    ANTHROPIC_CUSTOM_HEADERS: 'X-Team: keep\r\ndAtAbRiCkS-mOdEl-PrOvIdEr-SeRvIcE: catalog.schema.provider',
    CLAUDE_CODE_EXTRA_BODY: body});
  await $.session.start(start);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({caller_field: 'keep', smart_router_recipe_name: 'task_v3'});
});

test('legacy routing does not add an empty body or a disabled field', async ($, on) => {
  const env = setup(on, {...routed, ANTHROPIC_MODEL: 'databricks-claude-opus-4-8'});
  await $.session.start(start);
  expect(env.CLAUDE_CODE_EXTRA_BODY).toBeUndefined();
  env.ENABLE_SMART_ROUTING_SUBAGENT_ONLY = '0';
  env.CLAUDE_CODE_EXTRA_BODY = '{"caller_field":"keep","smart_router_recipe_name":"DISABLED"}';
  await $.session.start(start);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({caller_field: 'keep'});
});

test('session controls override the launch flags', async ($, on) => {
  const env = setup(on, {
    ...routed, SMART_ROUTER_NAME: 'task_v3', UCODE_SESSION_ENV_FILE: '/session/env.json',
    CLAUDE_CODE_EXTRA_BODY: `{"caller_field":"keep","${RECIPE_FIELD}":"task_v3"}`,
  });
  let enabled = false;
  on('fs.read', () => ({ value: JSON.stringify({ ENABLE_SMART_ROUTING_SUBAGENT_ONLY: enabled ? '1' : '0' }) }));
  const event = { turnId: 'parent', index: 0, model: 'system.ai.claude-opus-4-8', messageCount: 1 } as const;
  const chunk = { kind: 'text', index: 0, text: 'Answer' } as const;
  const result = { turnId: event.turnId, index: event.index, answer: chunk.text, toolUses: [], stopReason: 'end_turn', usage: null } as const;
  on('turn.step', async function* () { yield chunk; return result; });
  await $.session.start(start);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({ caller_field: 'keep', [RECIPE_FIELD]: 'DISABLED' });
  for (const value of [true, false] as const) {
    enabled = value;
    // Settings can reload between steps and restore a stale body.
    env.CLAUDE_CODE_EXTRA_BODY = `{"caller_field":"keep","${RECIPE_FIELD}":"stale"}`;
    const stream = $.turn.step(event);
    expect(await stream.next()).toEqual({ done: false, value: chunk });
    expect(await stream.next()).toEqual({ done: true, value: result });
    expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({
      caller_field: 'keep', [RECIPE_FIELD]: value ? 'task_v3' : 'DISABLED',
    });
  }
});

test('the marker is copied into the body on every turn', async ($, on) => {
  const env = setup(on, {
    ...routed, UG_CLAUDE_DEFAULT_MODEL: 'system.ai.claude-opus-5-5', CLAUDE_CODE_EXTRA_BODY: body,
  });
  const { event, chunk, result } = turn(on);
  const expected = {
    caller_field: 'keep', [RECIPE_FIELD]: 'stable', [DEFAULT_MODEL_FIELD]: 'system.ai.claude-opus-5-5',
  };
  await $.session.start(start);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual(expected);
  env.CLAUDE_CODE_EXTRA_BODY = body;
  await stepTurn($.turn.step(event), chunk, result);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual(expected);
});

test('an unset, empty, or whitespace-only marker preserves a caller-set or inherited default_model on a routed launch', async ($, on) => {
  // Preserving, never deleting: a nested launch inherits the parent's body, and a marker that is
  // absent or blank writes nothing, so the caller's field stays while the recipe is still recorded.
  const caller = `{"caller_field":"keep","${DEFAULT_MODEL_FIELD}":"caller-model"}`;
  const env = setup(on, { ...routed });
  for (const marker of [undefined, '', '   ']) {
    env.UG_CLAUDE_DEFAULT_MODEL = marker;
    env.CLAUDE_CODE_EXTRA_BODY = caller;
    await $.session.start(start);
    expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({
      caller_field: 'keep', [DEFAULT_MODEL_FIELD]: 'caller-model', [RECIPE_FIELD]: 'stable',
    });
  }
});

test('an unset marker keeps a caller default_model on an unrouted body untouched', async ($, on) => {
  // Nothing ug manages applies: the body is byte-identical, including the caller's field.
  const caller = `{"caller_field":"keep","${DEFAULT_MODEL_FIELD}":"caller-model"}`;
  const env = setup(on, { ENABLE_SMART_ROUTING_SUBAGENT_ONLY: '0', CLAUDE_CODE_EXTRA_BODY: caller });
  await $.session.start(start);
  expect(env.CLAUDE_CODE_EXTRA_BODY).toBe(caller);
});

// Cowork sessions freeze the recipe per main turn and per child; the child state lives in
// the store keyed by session and agent.
test('Cowork toggles freeze the current turn and each launched child independently', async ($, on) => {
  const env = setup(on, {...routed, ENABLE_SMART_ROUTING_V2: '1', SMART_ROUTER_NAME: 'task_v3',
    UCODE_SESSION_ENV_FILE: '/session/controls.cowork.json', CLAUDE_CODE_EXTRA_BODY: body});
  let enabled = true;
  const stored = new Map<string, any>();
  on('fs.read', () => ({value: JSON.stringify({ENABLE_SMART_ROUTING_SUBAGENT_ONLY: enabled ? '1' : '0'})}));
  on('store.get', ($, e) => ({value: stored.get(e.key)}));
  on('store.set', ($, e) => {stored.set(e.key, e.value); return {value: undefined};});
  on('session.id', () => ({value: 'cowork-session'}));
  on('session.end', () => ({sessionId: 'cowork-session'}));
  on('agent.spawn', ($, e) => ({agentId: e.name, model: e.parentModel}));
  const observed: {turn: string; agent?: string; recipe: string}[] = [];
  on('turn.step', async function* ($, e) {
    observed.push({turn: e.turnId, agent: e.agentId, recipe: JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!).smart_router_recipe_name});
    return {turnId: e.turnId, index: e.index, answer: 'Done', toolUses: [], stopReason: 'end_turn', usage: null};
  });
  const step = async (turnId: string, agentId?: string) => {
    const stream = $.turn.step({turnId, agentId, index: 0, model: 'system.ai.claude-opus-4-8', messageCount: 1});
    await stream.next();
  };
  const spawn = async (name: string, resume?: string) => $.agent.spawn({tool_use_id: name, name, resume,
    description: name, subagentType: 'general-purpose', provider: {plugin: 'engine', tier: 'core'},
    prompt: 'Read the file', parentModel: 'parent', background: true, fork: false,
    permissionMode: 'default', cwd: '/work'});
  await $.session.start(start);
  await step('parent-on');
  await spawn('child-on');
  enabled = false;
  await step('parent-on');
  await step('child-first-turn', 'child-on');
  await step('parent-off');
  await spawn('child-off');
  enabled = true;
  await step('child-off-first-turn', 'child-off');
  await step('parent-back-on');
  await spawn('child-on', 'child-on');
  await step('resumed-child', 'child-on');
  await $.session.end({reason: 'resume'});
  enabled = false;
  await step('restored-child', 'child-on');
  expect(observed.map(row => row.recipe)).toEqual([
    'task_v3', 'task_v3', 'task_v3', 'DISABLED', 'DISABLED', 'task_v3', 'task_v3', 'task_v3',
  ]);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!).caller_field).toBe('keep');
  expect(stored.size).toBe(2);
});

test('invalid Cowork controls disable attribution until repaired', async ($, on) => {
  const env = setup(on, {...routed, ENABLE_SMART_ROUTING_V2: '1', SMART_ROUTER_NAME: 'task_v3',
    UCODE_SESSION_ENV_FILE: '/session/controls.cowork.json', CLAUDE_CODE_EXTRA_BODY: body});
  let contents = '';
  on('fs.read', () => {
    if (contents === 'unreadable') throw new Error('Controls are unreadable');
    return {value: contents};
  });
  on('turn.step', async function* ($, e) {
    return {turnId: e.turnId, index: e.index, answer: 'Done', toolUses: [], stopReason: 'end_turn', usage: null};
  });
  const cases = ['{broken', 'null', '[]', '{}',
    '{"ENABLE_SMART_ROUTING_SUBAGENT_ONLY":"yes"}',
    '{"ENABLE_SMART_ROUTING_SUBAGENT_ONLY":true}', 'unreadable',
    '{"ENABLE_SMART_ROUTING_SUBAGENT_ONLY":"1"}'];
  for (const [index, value] of cases.entries()) {
    contents = value;
    const stream = $.turn.step({turnId: `turn-${index}`, index: 0, model: 'system.ai.claude-opus-4-8', messageCount: 1});
    await stream.next();
    expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({caller_field: 'keep',
      [RECIPE_FIELD]: index === cases.length - 1 ? 'task_v3' : 'DISABLED'});
  }
});

test('unavailable attribution storage preserves an admitted Cowork child', async ($, on) => {
  setup(on, {...routed, UCODE_SESSION_ENV_FILE: '/session/controls.cowork.json'});
  on('fs.read', () => ({value: JSON.stringify(routed)}));
  on('session.id', () => ({value: 'session-one'}));
  on('store.set', () => {throw new Error('Storage unavailable');});
  on('agent.spawn', () => ({agentId: 'child-one', model: 'child-model'}));
  const result = await $.agent.spawn({tool_use_id: 'one', name: 'child', description: 'Read file',
    subagentType: 'general-purpose', provider: {plugin: 'engine', tier: 'core'},
    prompt: 'Read the file', parentModel: 'parent', background: true, fork: false,
    permissionMode: 'default', cwd: '/work'});
  expect(result).toEqual({agentId: 'child-one', model: 'child-model'});
});

test('a Cowork session carrying only the marker gains no recipe', async ($, on) => {
  // A Cowork turn records off explicitly, but this launch never routed — the marker alone
  // says ug launched it — so a body without a recipe stays recipe-less; only the model
  // report is ug's to write.
  const { event, chunk, result } = turn(on);
  const env = setup(on, {
    UG_CLAUDE_DEFAULT_MODEL: 'system.ai.claude-opus-5-5',
    UCODE_SESSION_ENV_FILE: '/session/controls.cowork.json',
    CLAUDE_CODE_EXTRA_BODY: body,
  });
  await $.session.start(start);
  await stepTurn($.turn.step(event), chunk, result);
  expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({
    caller_field: 'keep', [DEFAULT_MODEL_FIELD]: 'system.ai.claude-opus-5-5',
  });
});

const UG_AGENT = 'ucode/1.2.3 claude/2.1.290 (linux ubuntu-24.04; x86_64)';

test('an interactive session appends the cli entrypoint to the ug User-Agent', async ($, on) => {
  const env = setup(on, { ANTHROPIC_CUSTOM_HEADERS: `X-Team: eng\nUser-Agent: ${UG_AGENT}` });

  await $.session.start(start);

  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(
    'X-Team: eng\nUser-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, cli) (linux ubuntu-24.04; x86_64)',
  );
});

test('a non-interactive session appends the sdk-cli entrypoint', async ($, on) => {
  const env = setup(on, { ANTHROPIC_CUSTOM_HEADERS: `User-Agent: ${UG_AGENT}` });

  await $.session.start({ ...start, isInteractive: false });

  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(
    'User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, sdk-cli) (linux ubuntu-24.04; x86_64)',
  );
});

test('an admin User-Agent is left untouched', async ($, on) => {
  const admin = 'User-Agent: corp-agent/1 claude/2.1.290 (linux; x86_64)';
  const env = setup(on, { ANTHROPIC_CUSTOM_HEADERS: admin });

  await $.session.start({ ...start, isInteractive: false });

  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(admin);
});

test('missing headers or a usable configured Claude version leave the User-Agent untouched', () => {
  const unknown = 'User-Agent: ucode/1.2.3 claude/unknown (linux; x86_64)';
  expect(withEntrypoint(unknown, true)).toBeUndefined();
  expect(withEntrypoint(unknown, false, 'invalid')).toBeUndefined();
  expect(withEntrypoint('User-Agent: ucode/1.2.3 (linux; x86_64)', false)).toBeUndefined();
  expect(withEntrypoint('X-Team: eng', true)).toBeUndefined();
});

test('a running version tags an unknown configured version in both modes', async ($, on) => {
  const original = 'User-Agent: ucode/1.2.3 claude/unknown (macos 26.7; arm64)';
  const env = setup(on, { ANTHROPIC_CUSTOM_HEADERS: original }, '2.1.325');
  for (const [interactive, entrypoint] of [[true, 'cli'], [false, 'sdk-cli']] as const) {
    env.ANTHROPIC_CUSTOM_HEADERS = original;
    await $.session.start({ ...start, isInteractive: interactive });
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(
      `User-Agent: ucode/1.2.3 claude/unknown claude-code/2.1.325 (external, ${entrypoint}) (macos 26.7; arm64)`,
    );
  }
});

test('unknown interactivity never defaults to interactive', async ($, on) => {
  const header = `User-Agent: ${UG_AGENT}`;
  const env = setup(on, { ANTHROPIC_CUSTOM_HEADERS: header });

  await $.session.start({ surface: 'terminal', cwd: '/work' } as never);

  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(header);
  expect(withEntrypoint(header, undefined)).toBeUndefined();
});

test('identical entrypoint tags are unchanged', () => {
  const tagged = 'User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, cli) (linux; x86_64)';
  expect(withEntrypoint(tagged, true, '2.1.290')).toBeUndefined();
  expect(withEntrypoint(tagged, true, '2.1.325')).toBe(
    'User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.325 (external, cli) (linux; x86_64)',
  );
});

test('unchanged entrypoint tags are not rewritten on later turns', async ($, on) => {
  const original = 'User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, cli) (linux; x86_64)';
  const env: Record<string, string | undefined> = { ANTHROPIC_CUSTOM_HEADERS: original };
  let writes = 0;
  on('session.version', () => ({ value: { version: '2.1.290' } }));
  on('env.get', ($, e) => ({ value: env[e.name] }));
  on('env.set', ($, e) => { writes++; env[e.name] = e.value; return { value: undefined }; });
  on('session.start', ($, e) => ({ cwd: e.cwd }));
  on('turn.step', async function* ($, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null };
  });

  await $.session.start(start);
  for (let i = 0; i < 2; i++) {
    const stream = $.turn.step({ turnId: 'parent', index: i, model: 'system.ai.claude-opus-4-8', messageCount: 1 });
    await stream.next();
  }
  expect(writes).toBe(0);
  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(original);
});

test('nested sessions replace inherited entrypoint tags in both directions', async ($, on) => {
  const original = 'X-Team: eng\nUser-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, cli) (linux; x86_64)';
  const env = setup(on, { ANTHROPIC_CUSTOM_HEADERS: original }, '2.1.325');

  await $.session.start({ ...start, isInteractive: false });
  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(
    'X-Team: eng\nUser-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.325 (external, sdk-cli) (linux; x86_64)',
  );
  await $.session.start(start);
  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(
    'X-Team: eng\nUser-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.325 (external, cli) (linux; x86_64)',
  );
});

test('foreign or older Claude User-Agents remain untouched', () => {
  expect(withEntrypoint('User-Agent: ucode/1.2.3 claude-code/2.1.325 (linux ubuntu-24.04; x86_64)', true)).toBeUndefined();
  expect(withEntrypoint('User-Agent: corp/1 claude-cli/2.1.325 (external, cli) (linux; x86_64)', false)).toBeUndefined();
  expect(withEntrypoint('User-Agent: ucode/1.2.3 claude/2.1.290 claude-cli/2.1.325 (external, cli) (linux; x86_64)', false)).toBeUndefined();
  expect(withEntrypoint('User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.325 (internal, cli) (linux; x86_64)', false)).toBeUndefined();
  expect(withEntrypoint('User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, cli) claude-cli/2.1.325 (linux; x86_64)', false)).toBeUndefined();
});

test('running version wins over configure-time version, with a safe fallback', async ($, on) => {
  const env = setup(on, { ANTHROPIC_CUSTOM_HEADERS: `User-Agent: ${UG_AGENT}` }, '2.1.325');
  await $.session.start(start);
  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(
    'User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.325 (external, cli) (linux ubuntu-24.04; x86_64)',
  );
  expect(withEntrypoint(`User-Agent: ${UG_AGENT}`, true, 'bad version')).toBe(
    'User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, cli) (linux ubuntu-24.04; x86_64)',
  );
});

test('entrypoint tagging preserves CRLF headers', () => {
  const original = `X-Team: eng\r\nUser-Agent: ${UG_AGENT}\r\nX-Launch: kept`;
  expect(withEntrypoint(original, true, '2.1.325')).toBe(
    'X-Team: eng\r\nUser-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.325 (external, cli) (linux ubuntu-24.04; x86_64)\r\nX-Launch: kept',
  );
});

test('an unavailable running version falls back to the configured version', async ($, on) => {
  const env: Record<string, string | undefined> = { ANTHROPIC_CUSTOM_HEADERS: `User-Agent: ${UG_AGENT}` };
  on('session.version', () => { throw new Error('version unavailable'); });
  on('env.get', ($, e) => ({ value: env[e.name] }));
  on('env.set', ($, e) => { env[e.name] = e.value; return { value: undefined }; });
  on('session.start', ($, e) => ({ cwd: e.cwd }));

  await $.session.start(start);

  expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(
    'User-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, cli) (linux ubuntu-24.04; x86_64)',
  );
});

test('header access failures do not block the recipe or event forwarding', async ($, on) => {
  const original = `User-Agent: ${UG_AGENT}`;
  const env: Record<string, string | undefined> = {
    ...routed, ANTHROPIC_CUSTOM_HEADERS: original, CLAUDE_CODE_EXTRA_BODY: body,
  };
  let failedOperation: 'get' | 'set' = 'get';
  on('session.model', () => ({ value: 'system.ai.claude-opus-4-8' }));
  on('settings.read', () => ({ value: {} }));
  on('session.version', () => ({ value: { version: '2.1.325' } }));
  on('env.get', ($, e) => {
    if (e.name === 'ANTHROPIC_CUSTOM_HEADERS' && failedOperation === 'get') throw new Error('header read failed');
    return { value: env[e.name] };
  });
  on('env.set', ($, e) => {
    if (e.name === 'ANTHROPIC_CUSTOM_HEADERS' && failedOperation === 'set') throw new Error('header write failed');
    env[e.name] = e.value;
    return { value: undefined };
  });
  on('session.start', ($, e) => ({ cwd: e.cwd }));
  const event = { turnId: 'parent', index: 0, model: 'system.ai.claude-opus-4-8', messageCount: 1 } as const;
  const chunk = { kind: 'text', index: 0, text: 'Answer' } as const;
  const result = { turnId: event.turnId, index: event.index, answer: chunk.text, toolUses: [], stopReason: 'end_turn', usage: null } as const;
  on('turn.step', async function* () { yield chunk; return result; });

  for (const operation of ['get', 'set'] as const) {
    failedOperation = operation;
    env.CLAUDE_CODE_EXTRA_BODY = body;
    expect((await $.session.start(start)).cwd).toBe('/work');
    expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({ caller_field: 'keep', [RECIPE_FIELD]: 'stable' });
    env.CLAUDE_CODE_EXTRA_BODY = body;
    const stream = $.turn.step(event);
    expect(await stream.next()).toEqual({ done: false, value: chunk });
    expect(await stream.next()).toEqual({ done: true, value: result });
    expect(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!)).toEqual({ caller_field: 'keep', [RECIPE_FIELD]: 'stable' });
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(original);
  }
});

test('repeated turns restore one entrypoint and preserve launch headers in both modes', async ($, on) => {
  const original = `X-Team: eng\nUser-Agent: ${UG_AGENT}\nX-Launch: kept`;
  const env = setup(on, { ANTHROPIC_CUSTOM_HEADERS: original });
  const event = { turnId: 'parent', index: 1, model: 'system.ai.claude-opus-4-8', messageCount: 3 };
  on('turn.step', async function* () {
    return { turnId: event.turnId, index: event.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as const;
  });
  for (const [interactive, entrypoint] of [[true, 'cli'], [false, 'sdk-cli']] as const) {
    env.ANTHROPIC_CUSTOM_HEADERS = original;
    await $.session.start({ ...start, isInteractive: interactive });
    for (let i = 0; i < 3; i++) {
      if (i === 1) env.ANTHROPIC_CUSTOM_HEADERS = original;
      const stream = $.turn.step(event);
      await stream.next();
      expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe(
        `X-Team: eng\nUser-Agent: ucode/1.2.3 claude/2.1.290 claude-code/2.1.290 (external, ${entrypoint}) (linux ubuntu-24.04; x86_64)\nX-Launch: kept`,
      );
    }
  }
});
