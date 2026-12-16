// Read and link an already existing independent GLOBAL project without
// adopting, rebuilding, deleting, or moving its state, containers or volumes.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Dependency order with the gateway last. Every service in
// common/global-compose.yml must be listed here exactly once: the live GLOBAL
// is only read, so an unlisted service means this kit cannot verify the whole
// project and stops instead of touching it.
export const globalServices = ['neo4j', 'qdrant', 'llm-proxy', 'embeddings', 'memory', 'gdrive', 'graphiti', 'cognee', 'gateway'];
// Services behind an opt-in Compose profile (for example ollama). They are
// never required, never started by the kit, and must still be unique.
export const optionalGlobalServices = ['ollama'];
const statusIds = ['sequentialthinking', 'graphiti', 'cognee', 'memory-bank-mcp', 'context7', 'duckduckgo', 'fetch', 'io-draw', 'mcp-compass', 'gdrive', 'neo4j-global', 'qdrant-global', 'playwright'];
function fail(message) { throw new Error(message); }
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(DOCKER_HOST|DOCKER_CONTEXT|DOCKER_TLS_VERIFY|DOCKER_CERT_PATH)$/i.test(name)));
}
function command(ctx, args, { inherit = false } = {}) {
  const result = spawnSync('docker', ['--context', ctx, ...args], { env: cleanEnv(), encoding: 'utf8', stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (result.error || result.status !== 0) fail(`Docker could not ${args[0]} ${args[1] || ''}; inspect the existing GLOBAL locally.`);
  return inherit ? '' : result.stdout.trim();
}
function inspect(ctx, kind, name) {
  let item;
  try { item = JSON.parse(command(ctx, [kind, 'inspect', name]))[0]; } catch { fail(`Cannot inspect ${kind} ${name}.`); }
  if (!item || typeof item !== 'object') fail(`Invalid ${kind} inspection.`);
  return item;
}
function dockerList(value) { return value ? value.split(/\s+/).filter(Boolean) : []; }
function envMap(entries) {
  if (!Array.isArray(entries)) fail('GLOBAL gateway environment is unavailable.');
  const values = Object.create(null);
  for (const item of entries) {
    if (typeof item !== 'string' || !item.includes('=')) fail('GLOBAL gateway environment is invalid.');
    const index = item.indexOf('=');
    const key = item.slice(0, index);
    if (Object.hasOwn(values, key)) fail('GLOBAL gateway environment contains duplicate settings.');
    values[key] = item.slice(index + 1);
  }
  return values;
}
function checkGlobalLabels(labels, project, id) {
  if (labels?.['com.docker.compose.project'] !== project || labels?.['com.multfinite.mcpkit.instance'] !== id) fail('GLOBAL resource ownership is ambiguous; it was not changed.');
}

// Check the gateway, every existing service and both networks by identity. No
// build directory or .env is needed; those may have moved independently of the
// still-running GLOBAL. Docker inspect contains secrets and is never printed.
export function inspectLiveGlobal(ctx, project, { requireRunning = true } = {}) {
  const match = /^mcpkit-global-([a-f0-9]{16})$/.exec(project || '');
  if (!match) fail('The selected GLOBAL project is not an independent kit project.');
  const id = match[1];
  const ids = dockerList(command(ctx, ['container', 'ls', '-a', '-q', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`]));
  const items = new Map();
  for (const containerId of ids) {
    if (!/^[a-f0-9]{64}$/.test(containerId)) fail('Unexpected GLOBAL container ID.');
    const item = inspect(ctx, 'container', containerId);
    const labels = item.Config?.Labels || {};
    checkGlobalLabels(labels, project, id);
    if (String(labels['com.docker.compose.oneoff'] || '').toLowerCase() === 'true') continue;
    const service = labels['com.docker.compose.service'];
    if (!(globalServices.includes(service) || optionalGlobalServices.includes(service)) || items.has(service)) fail('GLOBAL services are missing or ambiguous; no container was changed.');
    items.set(service, item);
  }
  if (globalServices.some((service) => !items.has(service))) fail('The installed GLOBAL is incomplete; no container or data was deleted.');
  if (requireRunning && globalServices.some((service) => items.get(service).State?.Running !== true)) fail('One or more existing GLOBAL containers are stopped.');
  const gateway = items.get('gateway');
  if (!new RegExp(`^/${project}-gateway-[0-9]+$`).test(gateway.Name || '')) fail('Unexpected GLOBAL gateway name.');
  const env = envMap(gateway.Config?.Env);
  if (env.MCPKIT_INSTANCE_ID !== id || !/^[a-f0-9]{64}$/.test(env.MCPKIT_GATEWAY_KEY || '') ||
      !/^[a-f0-9]{64}$/.test(env.MCPKIT_CONTROL_KEY || '') || env.MCPKIT_GATEWAY_KEY === env.MCPKIT_CONTROL_KEY) {
    fail('GLOBAL gateway credentials or identity are invalid; they were not replaced.');
  }
  const bindings = gateway.HostConfig?.PortBindings?.['13001/tcp'];
  if (!Array.isArray(bindings) || bindings.length !== 1 || bindings[0].HostIp !== '127.0.0.1' || !/^\d+$/.test(bindings[0].HostPort || '')) fail('GLOBAL gateway host binding is unexpected.');
  const client = inspect(ctx, 'network', `${project}_client`);
  const backend = inspect(ctx, 'network', `${project}_default`);
  checkGlobalLabels(client.Labels, project, id);
  checkGlobalLabels(backend.Labels, project, id);
  if (client.Internal !== true || client.Labels?.['com.docker.compose.network'] !== 'client' || backend.Labels?.['com.docker.compose.network'] !== 'default') fail('The GLOBAL networks are not the expected isolated pair.');
  const clientMembers = Object.keys(client.Containers || {});
  const backendMembers = Object.keys(backend.Containers || {});
  if (requireRunning && (!clientMembers.includes(gateway.Id) || !backendMembers.includes(gateway.Id))) fail('The GLOBAL gateway is not connected to both expected networks.');
  if (gateway.State?.Running && !(gateway.NetworkSettings?.Networks?.[`${project}_client`]?.Aliases || []).includes(`${project}-gateway`)) fail('The GLOBAL gateway network alias is missing.');
  for (const member of clientMembers) {
    if (member === gateway.Id) continue;
    const item = inspect(ctx, 'container', member);
    const labels = item.Config?.Labels || {};
    const metaProject = labels['com.docker.compose.project'] || '';
    if (!/^mcpkit-meta-[a-f0-9]{16}$/.test(metaProject) || labels['com.multfinite.mcpkit.instance'] !== metaProject.slice(-16) ||
        labels['com.docker.compose.service'] !== 'app' || backendMembers.includes(member) ||
        (item.NetworkSettings?.Networks?.[`${project}_client`]?.Aliases || []).includes(`${project}-gateway`)) {
      fail('An unexpected container or gateway alias is present on the GLOBAL client network.');
    }
  }
  if (!/^[a-f0-9]{64}$/.test(client.Id || '')) fail('GLOBAL client network ID is invalid.');
  return { ctx, project, id, items, gatewayId: gateway.Id, gatewayKey: env.MCPKIT_GATEWAY_KEY,
    clientNetworkId: client.Id, clientMembers, backendMembers, url: `http://${project}-gateway:13001` };
}
