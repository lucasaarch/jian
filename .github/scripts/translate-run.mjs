import { appendFile, lstat, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  eligibility,
  finalText,
  fingerprint,
  planWrite,
  prepareTranslation,
  request,
  TRANSLATION_INSTRUCTION,
  translationSchema,
  validateTranslation,
} from './translate-core.mjs';

const config = JSON.parse(await readFile(new URL('./translate-config.json', import.meta.url)));
const workflow = '.github/workflows/translate.yml';
const relayWorkflow = '.github/workflows/translate-pr-signal.yml';
const generationStep = 'Generate translation';
const contextKeys = [
  'repo',
  'kind',
  'number',
  'event',
  'eventName',
  'ref',
  'defaultBranch',
  'workflowSha',
  'runId',
  'runAttempt',
  'actor',
  'dryRun',
  'id',
  'contentHash',
  'sourceHead',
  'sourceRepoId',
];

// Three outcomes. 'refused' is the translator doing its job, a text left as it is, and ends green:
// a pull request must not show a failure because of what its author wrote. 'failed' is something
// that broke, and ends red.
const done = (state, reason, extra = {}) => ({ state, reason, ...extra });
const refused = (reason) => done('refused', reason);
const fail = (code) => {
  throw new Error(code);
};
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const createTransport = (fetchImpl = globalThis.fetch) => ({
  fetch: fetchImpl,
  now: Date.now,
  sleep: wait,
});

function githubURL(path, query = {}) {
  const prefix = `/repos/${config.repositories[0]}`;
  if (
    !path.startsWith(prefix) ||
    !/^(?:|\/issues\/[1-9]\d*|\/pulls(?:\/[1-9]\d*)?|\/collaborators\/[A-Za-z0-9-]+\/permission|\/actions\/workflows\/translate\.yml\/runs|\/actions\/runs\/[1-9]\d*(?:\/attempts\/[1-9]\d*\/jobs)?)$/.test(
      path.slice(prefix.length),
    )
  )
    fail('ROUTE_REFUSED');
  const url = new URL(`https://api.github.com${path}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.href;
}
const headers = (token) => ({
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': config.apiVersion,
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
async function read(path, transport, token, query) {
  const url = githubURL(path, query);
  for (let attempt = 0; attempt < config.githubReadAttempts; attempt++) {
    let response;
    try {
      response = await request(
        url,
        {
          method: 'GET',
          headers: headers(token),
          signal: AbortSignal.timeout(30000),
        },
        transport,
        [200],
      );
    } catch {
      response = { status: 503 };
    }
    if (response.data !== undefined) return response.data;
    if (![429, 500, 502, 503, 504].includes(response.status)) break;
    if (attempt < config.githubReadAttempts - 1) await transport.sleep(1000 * 2 ** attempt);
  }
  fail('GITHUB_READ_FAILED');
}
const root = (c) => `/repos/${c.repo}`;
const itemPath = (c) => `${root(c)}/${c.kind === 'pull' ? 'pulls' : 'issues'}/${c.number}`;

/** This very run, as GitHub records it, is the workflow it claims to be. */
async function verifyRun(c, transport, token) {
  const run = await read(`${root(c)}/actions/runs/${c.runId}`, transport, token);
  if (
    run?.id !== c.runId ||
    run.path !== workflow ||
    run.event !== c.eventName ||
    run.run_attempt !== 1 ||
    run.repository?.full_name !== c.repo ||
    run.status !== 'in_progress' ||
    (c.eventName === 'workflow_dispatch' && run.actor?.login !== c.actor)
  )
    fail('RUN_ORIGIN_REFUSED');
}

/** Resolve an unprivileged signal using only GitHub metadata, never its files or outputs. */
async function pullFromRelay(env, event, transport, token) {
  const id = event.workflow_run?.id;
  if (
    event.action !== 'completed' ||
    !positive(id) ||
    !config.repositories.includes(env.TRANSLATE_REPOSITORY)
  )
    return null;
  const repo = env.TRANSLATE_REPOSITORY;
  const run = await read(`/repos/${repo}/actions/runs/${id}`, transport, token);
  const owner = run.head_repository?.owner?.login;
  const repoId = run.head_repository?.id;
  if (
    run.id !== id ||
    run.path !== relayWorkflow ||
    run.repository?.full_name !== repo ||
    run.event !== 'pull_request' ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    run.run_attempt !== 1 ||
    run.actor?.type !== 'User' ||
    !/^[A-Za-z0-9-]+$/.test(run.actor?.login ?? '') ||
    !/^[A-Za-z0-9-]+$/.test(owner ?? '') ||
    !positive(repoId) ||
    !/^[a-f0-9]{40}$/.test(run.head_sha ?? '') ||
    typeof run.head_branch !== 'string' ||
    !run.head_branch ||
    run.head_branch.length > 255
  )
    return null;

  const jobs = await read(`/repos/${repo}/actions/runs/${id}/attempts/1/jobs`, transport, token);
  if (
    !Array.isArray(jobs.jobs) ||
    !jobs.jobs.some(
      (job) =>
        job.name === 'signal' &&
        job.conclusion === 'success' &&
        job.steps?.some(
          (step) => step.name === 'Signal metadata update' && step.conclusion === 'success',
        ),
    )
  )
    return null;

  // workflow_run can omit pull_requests for forks. Ask for candidates under the exact
  // source owner/ref and require a unique PR with the same repository identity and commit.
  const pulls = await read(`/repos/${repo}/pulls`, transport, token, {
    state: 'open',
    base: env.TRANSLATE_DEFAULT_BRANCH,
    head: `${owner}:${run.head_branch}`,
    per_page: '10',
  });
  if (!Array.isArray(pulls) || pulls.length >= 10) return null;
  const matches = pulls.filter(
    (pr) =>
      positive(pr.number) &&
      positive(pr.id) &&
      pr.base?.repo?.full_name === repo &&
      pr.base?.ref === env.TRANSLATE_DEFAULT_BRANCH &&
      pr.head?.repo?.id === repoId &&
      pr.head?.ref === run.head_branch &&
      pr.head?.sha === run.head_sha,
  );
  if (matches.length !== 1) return null;
  return {
    item: matches[0],
    actor: run.actor.login,
    head: run.head_sha,
    repoId,
  };
}

/** The item now, with the permission a manual run was asked by. */
async function fresh(c, transport, token) {
  const repo = await read(root(c), transport, token),
    item = await read(itemPath(c), transport, token);
  const permission =
    c.event === 'manual' || c.event === 'manualdry'
      ? (await read(`${root(c)}/collaborators/${c.actor}/permission`, transport, token)).permission
      : undefined;
  if (
    c.eventName === 'workflow_run' &&
    (item.base?.repo?.full_name !== c.repo ||
      item.head?.repo?.id !== c.sourceRepoId ||
      item.head?.sha !== c.sourceHead)
  ) {
    return { item, decision: refused('CHANGED') };
  }
  return {
    item,
    decision: eligibility(c, repo, item, permission, config.repositories),
  };
}

async function runsThisMonth(c, transport, token, since) {
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const data = await read(`${root(c)}/actions/workflows/translate.yml/runs`, transport, token, {
      created: `>=${since.toISOString().slice(0, 10)}`,
      per_page: '100',
      page: String(page),
    });
    if (!Array.isArray(data?.workflow_runs)) fail('GITHUB_READ_FAILED');
    runs.push(...data.workflow_runs);
    if (data.workflow_runs.length < 100) return runs;
  }
  return null;
}

/**
 * Whether another generation fits the budget, counted from what GitHub recorded. Runs for different
 * items can start together, so a burst may pass the limit by the few that were running: it bounds
 * spending, it is not a ledger. Only this month's runs are read, so a long history never blocks it.
 */
async function withinBudget(c, transport, token) {
  const now = transport.now(),
    since = new Date(now);
  since.setUTCDate(1);
  since.setUTCHours(0, 0, 0, 0);
  const runs = await runsThisMonth(c, transport, token, since);
  if (!runs) return false;
  let month = 0,
    hour = 0;
  for (const run of runs) {
    // A run whose gate refused it, like an app's pull request, did nothing and costs no read.
    if (run.id === c.runId || run.conclusion === 'skipped') continue;
    // The default jobs route shows only the latest attempt; an earlier one may have generated.
    for (let attempt = 1; attempt <= (run.run_attempt ?? 1); attempt++) {
      const data = await read(
        `${root(c)}/actions/runs/${run.id}/attempts/${attempt}/jobs`,
        transport,
        token,
        { per_page: '100' },
      );
      for (const job of data?.jobs ?? [])
        for (const step of job.steps ?? []) {
          const started = Date.parse(step.started_at);
          if (step.name !== generationStep || step.conclusion === 'skipped' || !started) continue;
          month++;
          if (started > now - 3600000) hour++;
        }
    }
  }
  return month < config.maxMonthlyGenerations && hour < config.maxHourlyGenerations;
}

function runScope(env) {
  return {
    repo: env.TRANSLATE_REPOSITORY,
    eventName: env.TRANSLATE_EVENT_NAME,
    ref: env.TRANSLATE_REF,
    defaultBranch: env.TRANSLATE_DEFAULT_BRANCH,
    workflowSha: env.SOURCE_SHA,
    runId: Number(env.TRANSLATE_RUN_ID),
    runAttempt: Number(env.TRANSLATE_RUN_ATTEMPT),
  };
}

function validateRunScope(c) {
  if (
    !config.repositories.includes(c?.repo) ||
    !['issues', 'workflow_run', 'workflow_dispatch'].includes(c.eventName) ||
    typeof c.defaultBranch !== 'string' ||
    c.ref !== `refs/heads/${c.defaultBranch}` ||
    !/^[a-f0-9]{40}$/.test(c.workflowSha) ||
    !positive(c.runId) ||
    c.runAttempt !== 1
  )
    fail('CONTEXT_REFUSED');
}

function contextFrom(env, event, relay) {
  const manual = env.TRANSLATE_EVENT_NAME === 'workflow_dispatch',
    dryRun = env.TRANSLATE_DRY_RUN === 'true',
    kind = manual ? env.TRANSLATE_KIND : env.TRANSLATE_EVENT_NAME === 'issues' ? 'issue' : 'pull',
    item = kind === 'issue' ? event.issue : relay?.item,
    number = manual ? Number(env.TRANSLATE_NUMBER) : item?.number,
    c = {
      ...runScope(env),
      kind,
      number,
      event: manual ? (dryRun ? 'manualdry' : 'manual') : relay ? 'edited' : event.action,
      actor: relay?.actor ?? env.TRANSLATE_ACTOR,
      dryRun,
    };
  if (!manual) c.id = item?.id;
  if (relay) Object.assign(c, { sourceHead: relay.head, sourceRepoId: relay.repoId });
  validateContext(c);
  return c;
}

function validateContext(c) {
  validateRunScope(c);
  if (
    !['issue', 'pull'].includes(c.kind) ||
    !positive(c.number) ||
    !['edited', 'manual', 'manualdry'].includes(c.event) ||
    (c.eventName === 'workflow_run'
      ? c.kind !== 'pull' ||
        c.event !== 'edited' ||
        !/^[a-f0-9]{40}$/.test(c.sourceHead ?? '') ||
        !positive(c.sourceRepoId)
      : c.sourceHead !== undefined || c.sourceRepoId !== undefined) ||
    !/^[A-Za-z0-9-]+(?:\[bot\])?$/.test(c.actor) ||
    typeof c.dryRun !== 'boolean' ||
    c.dryRun !== (c.event === 'manualdry') ||
    (c.id !== undefined && !positive(c.id)) ||
    (c.contentHash !== undefined && !/^[a-f0-9]{64}$/.test(c.contentHash)) ||
    Object.keys(c).some((key) => !contextKeys.includes(key))
  )
    fail('CONTEXT_REFUSED');
}
function storedContext(raw) {
  const c = JSON.parse(raw);
  validateContext(c);
  if (!c.id || !c.contentHash) fail('CONTEXT_REFUSED');
  return c;
}

/** Admits the run: nothing here costs a generation or holds a credential that could write. */
export async function collect(env, transport = createTransport()) {
  if (!config.enabled) return refused('DISABLED');
  validateRunScope(runScope(env));
  const stat = await lstat(env.GITHUB_EVENT_PATH);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 3 * 1024 * 1024)
    fail('CONTEXT_REFUSED');
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8')),
    token = env.GITHUB_TOKEN;
  const relay =
    env.TRANSLATE_EVENT_NAME === 'workflow_run'
      ? await pullFromRelay(env, event, transport, token)
      : undefined;
  if (relay === null) return refused('RELAY_REFUSED');
  const c = contextFrom(env, event, relay);
  await verifyRun(c, transport, token);
  const { item, decision } = await fresh(c, transport, token);
  if (decision.state !== 'ready') return decision;
  const prepared = prepareTranslation(item, config);
  if (prepared.state !== 'ready') return prepared;
  if (c.dryRun) return refused('DRY_RUN_VALIDATED');
  if (!(await withinBudget(c, transport, token))) return refused('BUDGET_EXHAUSTED');
  return done('ready', 'COLLECTED', {
    context: { ...c, id: item.id, contentHash: fingerprint(item) },
  });
}

async function unchanged(c, transport, token) {
  const { item, decision } = await fresh(c, transport, token);
  if (decision.state !== 'ready') return { refusal: decision };
  if (fingerprint(item) !== c.contentHash) return { refusal: refused('CHANGED') };
  return { item };
}

/** Asks the model. It holds the provider's key, so it must hold no way to write to GitHub. */
export async function infer(env, outputPath, transport = createTransport()) {
  if (Object.hasOwn(env, 'GITHUB_TOKEN') || !env.GEMINI_API_KEY) fail('CREDENTIAL_ISOLATION');
  const c = storedContext(env.TRANSLATE_CONTEXT),
    token = env.GITHUB_API_TOKEN;
  await verifyRun(c, transport, token);
  const { item, refusal } = await unchanged(c, transport, token);
  if (refusal) return refusal;
  const prepared = prepareTranslation(item, config);
  if (prepared.state !== 'ready') return prepared;
  const body = {
    systemInstruction: { parts: [{ text: TRANSLATION_INSTRUCTION }] },
    contents: [{ role: 'user', parts: [{ text: prepared.prompt }] }],
    generationConfig: {
      candidateCount: 1,
      responseMimeType: 'application/json',
      responseJsonSchema: translationSchema(prepared),
      maxOutputTokens: config.maxOutputTokens,
      thinkingConfig: { includeThoughts: false },
    },
  };
  const base = `https://generativelanguage.googleapis.com/v1beta/models/${config.model}`,
    options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY,
      },
    };
  const count = await request(
    `${base}:countTokens`,
    {
      ...options,
      body: JSON.stringify({
        generateContentRequest: { model: `models/${config.model}`, ...body },
      }),
      signal: AbortSignal.timeout(config.countTimeoutSeconds * 1000),
    },
    transport,
    [200],
    16384,
  );
  if (!Number.isSafeInteger(count.data?.totalTokens))
    return done('failed', 'TOKEN_COUNT_FAILED', { httpStatus: count.status });
  if (count.data.totalTokens > config.maxInputTokens) return refused('TOO_LARGE');
  // The author may have edited while the count ran: the paid call is for the current text only.
  const again = await unchanged(c, transport, token);
  if (again.refusal) return again.refusal;
  const response = await request(
    `${base}:generateContent`,
    {
      ...options,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.generationTimeoutSeconds * 1000),
    },
    transport,
    [200],
    65536,
  );
  if (response.status !== 200 || !response.data)
    return done('failed', 'GENERATION_FAILED', { httpStatus: response.status });
  let parsed;
  try {
    parsed = JSON.parse(finalText(response.data, config.maxOutputBytes));
  } catch {
    return refused('INVALID_TRANSLATION');
  }
  const checked = validateTranslation(parsed, prepared, config);
  if (checked.state !== 'ready') return checked;
  if (!checked.translation.needsTranslation) return refused('ALREADY_ENGLISH');
  await writeFile(outputPath, JSON.stringify({ context: c, translation: checked.translation }), {
    mode: 0o600,
    flag: 'wx',
  });
  return done('ready', 'INFERRED');
}

async function readArtifact(directory) {
  const stat = await lstat(directory),
    entries = await readdir(directory);
  if (!stat.isDirectory() || entries.length !== 1 || entries[0] !== 'artifact.json')
    fail('ARTIFACT_REFUSED');
  const file = await lstat(`${directory}/artifact.json`);
  if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1 || file.size > 32768)
    fail('ARTIFACT_REFUSED');
  return JSON.parse(await readFile(`${directory}/artifact.json`, 'utf8'));
}

/**
 * Writes the translation, and only over the exact text it was made from. GitHub has no conditional
 * write, so an edit landing between the last read and the PATCH is overwritten; it stays in the
 * item's edit history.
 */
export async function publish(env, directory, transport = createTransport()) {
  if (Object.hasOwn(env, 'GEMINI_API_KEY') || !env.GITHUB_TOKEN) fail('CREDENTIAL_ISOLATION');
  if (!config.enabled || !config.publishEnabled) return refused('DISABLED');
  const c = storedContext(env.TRANSLATE_CONTEXT),
    token = env.GITHUB_TOKEN,
    artifact = await readArtifact(directory);
  if (contextKeys.some((key) => artifact.context?.[key] !== c[key])) fail('ARTIFACT_REFUSED');
  await verifyRun(c, transport, token);
  const { item, refusal } = await unchanged(c, transport, token);
  if (refusal) return refusal;
  const prepared = prepareTranslation(item, config);
  if (prepared.state !== 'ready') return prepared;
  const checked = validateTranslation(artifact.translation, prepared, config);
  if (checked.state !== 'ready') return checked;
  const write = planWrite(checked.translation, item);
  if (!write) return refused('NOTHING_TO_WRITE');
  const again = await unchanged(c, transport, token);
  if (again.refusal) return again.refusal;
  let response;
  try {
    response = await request(
      githubURL(itemPath(c)),
      {
        method: 'PATCH',
        headers: { ...headers(token), 'Content-Type': 'application/json' },
        body: JSON.stringify(write),
        signal: AbortSignal.timeout(30000),
      },
      transport,
      [200],
    );
  } catch {
    fail('WRITE_UNCONFIRMED');
  }
  if (!response.data) fail('WRITE_UNCONFIRMED');
  const after = await read(itemPath(c), transport, token);
  if (
    after.title !== (write.title ?? item.title) ||
    (after.body ?? '') !== (write.body ?? item.body ?? '')
  )
    fail('WRITE_UNCONFIRMED');
  return done('ready', 'PUBLISHED');
}

const known = new Set([
  'ARTIFACT_REFUSED',
  'CONTEXT_REFUSED',
  'CREDENTIAL_ISOLATION',
  'GITHUB_READ_FAILED',
  'INVALID_RESPONSE',
  'REQUEST_FAILED',
  'ROUTE_REFUSED',
  'RUN_ORIGIN_REFUSED',
  'WRITE_UNCONFIRMED',
]);
export async function runCLI(argv, env = process.env, transport = createTransport()) {
  const [command, path] = argv;
  try {
    if (command === 'collect' && argv.length === 1) return await collect(env, transport);
    if (command === 'infer' && argv.length === 2) return await infer(env, path, transport);
    if (command === 'publish' && argv.length === 2) return await publish(env, path, transport);
    return done('failed', 'COMMAND_REFUSED');
  } catch (e) {
    return done('failed', known.has(e?.message) ? e.message : 'REQUEST_FAILED');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  const decision = await runCLI(process.argv.slice(2));
  const { context, ...shown } = decision;
  process.stdout.write(`${JSON.stringify(shown)}\n`);
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `ready=${decision.state === 'ready'}\n${context ? `context=${JSON.stringify(context)}\n` : ''}`,
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `Translation: ${decision.reason}\n`);
  if (decision.state === 'failed') process.exitCode = 1;
}
