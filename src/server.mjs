#!/usr/bin/env node
/**
 * QubitHost MCP server.
 *
 * Minimal, dependency-free MCP (Model Context Protocol) server over stdio
 * that exposes the QubitHost API (https://vm.qubithost.biz/api/v1) as tools.
 *
 * Configuration (environment):
 *   QUBITHOST_API_KEY    API key (Settings -> API on the QubitHost panel)
 *   QUBITHOST_API_KEY_FILE  path to a file containing the key
 *   QUBITHOST_BASE_URL   override the API base URL (default https://vm.qubithost.biz/api/v1)
 *
 * If no key is passed, the server looks for it in:
 *   ~/.qubithost/api_key, ~/.config/qubithost/api_key
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { cookieHeader, loadCookies, refreshCookies, userAgent } from './cookies.mjs';

const SERVER_NAME = 'qubithost';
const SERVER_VERSION = '1.0.0';
const BASE_URL = (process.env.QUBITHOST_BASE_URL || 'https://vm.qubithost.biz/api/v1').replace(/\/+$/, '');

let cachedKey;

async function getApiKey() {
  if (cachedKey) return cachedKey;
  if (process.env.QUBITHOST_API_KEY) {
    cachedKey = process.env.QUBITHOST_API_KEY.trim();
    return cachedKey;
  }
  const candidates = [];
  if (process.env.QUBITHOST_API_KEY_FILE) candidates.push(process.env.QUBITHOST_API_KEY_FILE);
  candidates.push(path.join(homedir(), '.qubithost', 'api_key'));
  candidates.push(path.join(homedir(), '.config', 'qubithost', 'api_key'));
  for (const file of candidates) {
    try {
      const value = (await readFile(file, 'utf8')).trim();
      if (value) {
        cachedKey = value;
        return cachedKey;
      }
    } catch {
      /* try next candidate */
    }
  }
  throw new Error(
    'QubitHost API key is not configured. Set QUBITHOST_API_KEY (or QUBITHOST_API_KEY_FILE), ' +
      'or put the key into ~/.qubithost/api_key. Create a key in QubitHost: Settings -> API.',
  );
}

async function apiRequest(method, endpoint, { query, body, retried } = {}) {
  const key = await getApiKey();
  const url = new URL(BASE_URL + endpoint);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
  }
  const headers = {
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
  };
  const cookieStore = await loadCookies();
  const cookies = cookieHeader(cookieStore);
  if (cookies) {
    headers.Cookie = cookies;
    headers['User-Agent'] = userAgent(cookieStore);
  }
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers, body: payload });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  // Cloudflare challenge pages are HTML and change wording over time ("Just a moment",
  // "Один момент", "Please wait a few seconds..."), so treat any HTML 403 as a challenge.
  // Real API errors come back as JSON.
  const isChallenge = res.status === 403 && typeof data === 'string' && /^\s*<(!doctype|html)/i.test(data);
  if (isChallenge) {
    if (!retried) {
      try {
        await refreshCookies();
      } catch (error) {
        throw new Error(`QubitHost API is blocked by Cloudflare and the clearance cookie could not be refreshed: ${error?.message || error}`);
      }
      return apiRequest(method, endpoint, { query, body, retried: true });
    }
    throw new Error(
      'QubitHost API is still blocked by Cloudflare after refreshing the clearance cookie. ' +
        'Open https://vm.qubithost.biz in the browser, pass the check, then retry.',
    );
  }
  if (!res.ok) {
    const detail = data && typeof data === 'object' && data.error ? data.error : typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data);
    throw new Error(`QubitHost API ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return data;
}

const vmidSchema = {
  type: 'integer',
  description: 'Proxmox VM id of the server (vmid), e.g. 118',
};

const tools = [
  {
    name: 'qubithost_me',
    description: 'Show information about the current QubitHost API key (name, scope, reseller flag, username).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => apiRequest('GET', '/me'),
  },
  {
    name: 'qubithost_list_servers',
    description: 'List all servers owned by this API key with status, CPU, RAM, disk, IP, cluster and uptime.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => apiRequest('GET', '/servers'),
  },
  {
    name: 'qubithost_get_server',
    description: 'Get one server: status, CPU, RAM, disk, IP.',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('GET', `/servers/${encodeURIComponent(vmid)}`),
  },
  {
    name: 'qubithost_start_server',
    description: 'Start a server. A blocked (banned) server cannot be started.',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('POST', `/servers/${encodeURIComponent(vmid)}/start`),
  },
  {
    name: 'qubithost_stop_server',
    description: 'Stop a server (hard stop, like pulling the power).',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('POST', `/servers/${encodeURIComponent(vmid)}/stop`),
  },
  {
    name: 'qubithost_shutdown_server',
    description: 'Gracefully shut down a server (sends ACPI shutdown to the OS).',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('POST', `/servers/${encodeURIComponent(vmid)}/shutdown`),
  },
  {
    name: 'qubithost_restart_server',
    description: 'Restart a server.',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('POST', `/servers/${encodeURIComponent(vmid)}/restart`),
  },
  {
    name: 'qubithost_set_hostname',
    description: 'Change the hostname of a server.',
    inputSchema: {
      type: 'object',
      properties: { vmid: vmidSchema, hostname: { type: 'string', description: 'New hostname, e.g. app-1' } },
      required: ['vmid', 'hostname'],
      additionalProperties: false,
    },
    handler: ({ vmid, hostname }) => apiRequest('POST', `/servers/${encodeURIComponent(vmid)}/hostname`, { body: { hostname } }),
  },
  {
    name: 'qubithost_server_stats',
    description: 'Load graph for a server over a timeframe.',
    inputSchema: {
      type: 'object',
      properties: {
        vmid: vmidSchema,
        timeframe: { type: 'string', enum: ['hour', 'day', 'week'], description: 'Timeframe of the graph (default hour)' },
      },
      required: ['vmid'],
      additionalProperties: false,
    },
    handler: ({ vmid, timeframe }) => apiRequest('GET', `/servers/${encodeURIComponent(vmid)}/stats`, { query: { timeframe } }),
  },
  {
    name: 'qubithost_server_console',
    description:
      'Get a one-time WebSocket URL for the server console. The URL is valid for 30 seconds, so connect immediately; the server must be running. ' +
      'Send text to type into the terminal; incoming text is terminal output. Set terminal size with "\\x01R:cols:rows".',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('GET', `/servers/${encodeURIComponent(vmid)}/console`),
  },
  {
    name: 'qubithost_list_snapshots',
    description: 'List snapshots of a server.',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('GET', `/servers/${encodeURIComponent(vmid)}/snapshots`),
  },
  {
    name: 'qubithost_create_snapshot',
    description: 'Create a snapshot of a server.',
    inputSchema: {
      type: 'object',
      properties: {
        vmid: vmidSchema,
        name: { type: 'string', description: 'Snapshot name, e.g. before-update' },
        description: { type: 'string', description: 'Optional snapshot description' },
      },
      required: ['vmid', 'name'],
      additionalProperties: false,
    },
    handler: ({ vmid, name, description }) =>
      apiRequest('POST', `/servers/${encodeURIComponent(vmid)}/snapshots`, { body: { name, description: description ?? '' } }),
  },
  {
    name: 'qubithost_restore_snapshot',
    description: 'Roll a server back to a snapshot.',
    inputSchema: {
      type: 'object',
      properties: { vmid: vmidSchema, name: { type: 'string', description: 'Snapshot name' } },
      required: ['vmid', 'name'],
      additionalProperties: false,
    },
    handler: ({ vmid, name }) => apiRequest('POST', `/servers/${encodeURIComponent(vmid)}/snapshots/${encodeURIComponent(name)}/restore`),
  },
  {
    name: 'qubithost_delete_snapshot',
    description: 'Delete a snapshot of a server.',
    inputSchema: {
      type: 'object',
      properties: { vmid: vmidSchema, name: { type: 'string', description: 'Snapshot name' } },
      required: ['vmid', 'name'],
      additionalProperties: false,
    },
    handler: ({ vmid, name }) => apiRequest('DELETE', `/servers/${encodeURIComponent(vmid)}/snapshots/${encodeURIComponent(name)}`),
  },
  {
    name: 'qubithost_list_backups',
    description: 'List backups of a server.',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('GET', `/servers/${encodeURIComponent(vmid)}/backups`),
  },
  {
    name: 'qubithost_create_backup',
    description: 'Create a backup of a server.',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('POST', `/servers/${encodeURIComponent(vmid)}/backups`),
  },
  {
    name: 'qubithost_reseller_quota',
    description: 'Reseller only: quota, usage, remaining resources and hourly creation limit.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => apiRequest('GET', '/reseller/quota'),
  },
  {
    name: 'qubithost_reseller_options',
    description: 'Reseller only: available clusters, OS templates and allowed resource limits.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => apiRequest('GET', '/reseller/options'),
  },
  {
    name: 'qubithost_reseller_create_servers',
    description:
      'Reseller only: create one or more servers. Creation runs in the background; poll each returned job with qubithost_reseller_job. ' +
      'If password is omitted a password is generated and returned once.',
    inputSchema: {
      type: 'object',
      properties: {
        hostname: { type: 'string', description: 'Hostname (suffixed -1, -2... when count > 1)' },
        count: { type: 'integer', minimum: 1, maximum: 10, description: 'How many servers to create (default 1)' },
        cluster: { type: 'string', description: 'Cluster name from qubithost_reseller_options' },
        cores: { type: 'integer', description: 'CPU cores' },
        ram: { type: 'integer', description: 'RAM in MB' },
        disk: { type: 'integer', description: 'Disk in GB' },
        template: { type: 'string', description: 'OS template id from qubithost_reseller_options' },
        password: { type: 'string', description: 'Root password (optional; generated when omitted)' },
      },
      additionalProperties: false,
    },
    handler: ({ hostname, count, cluster, cores, ram, disk, template, password }) => {
      const body = {};
      if (hostname !== undefined) body.hostname = hostname;
      if (count !== undefined) body.count = count;
      if (cluster !== undefined) body.cluster = cluster;
      if (cores !== undefined) body.cores = cores;
      if (ram !== undefined) body.ram = ram;
      if (disk !== undefined) body.disk = disk;
      if (template !== undefined) body.template = template;
      if (password !== undefined) body.password = password;
      return apiRequest('POST', '/reseller/servers', { body });
    },
  },
  {
    name: 'qubithost_reseller_job',
    description: 'Reseller only: status of a server creation job (steps create, start, ip; state done or error).',
    inputSchema: {
      type: 'object',
      properties: { job: { type: 'string', description: 'Job id returned by qubithost_reseller_create_servers' } },
      required: ['job'],
      additionalProperties: false,
    },
    handler: ({ job }) => apiRequest('GET', `/reseller/jobs/${encodeURIComponent(job)}`),
  },
  {
    name: 'qubithost_reseller_resize',
    description: 'Reseller only: change resources of a server. Disk can only grow.',
    inputSchema: {
      type: 'object',
      properties: {
        vmid: vmidSchema,
        cores: { type: 'integer', description: 'New CPU core count' },
        ram: { type: 'integer', description: 'New RAM in MB' },
        disk: { type: 'integer', description: 'New disk size in GB (grow only)' },
      },
      required: ['vmid'],
      additionalProperties: false,
    },
    handler: ({ vmid, cores, ram, disk }) => {
      const body = {};
      if (cores !== undefined) body.cores = cores;
      if (ram !== undefined) body.ram = ram;
      if (disk !== undefined) body.disk = disk;
      return apiRequest('POST', `/reseller/servers/${encodeURIComponent(vmid)}/resize`, { body });
    },
  },
  {
    name: 'qubithost_reseller_delete_server',
    description: 'Reseller only: stop and permanently delete a server and its disk. This is irreversible.',
    inputSchema: { type: 'object', properties: { vmid: vmidSchema }, required: ['vmid'], additionalProperties: false },
    handler: ({ vmid }) => apiRequest('DELETE', `/reseller/servers/${encodeURIComponent(vmid)}`),
  },
];

const toolMap = new Map(tools.map((t) => [t.name, t]));

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  if (method === undefined) return; // response to something we never send
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case 'initialize': {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          },
        });
        return;
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return;
      case 'ping':
        send({ jsonrpc: '2.0', id, result: {} });
        return;
      case 'tools/list':
        send({
          jsonrpc: '2.0',
          id,
          result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
        });
        return;
      case 'tools/call': {
        const name = params?.name;
        const tool = toolMap.get(name);
        if (!tool) {
          send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true } });
          return;
        }
        try {
          const args = params?.arguments ?? {};
          const data = await tool.handler(args);
          send({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] },
          });
        } catch (error) {
          send({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: `Error: ${error?.message || String(error)}` }], isError: true },
          });
        }
        return;
      }
      default:
        if (!isNotification) {
          send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
        }
    }
  } catch (error) {
    if (!isNotification) {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: error?.message || String(error) } });
    }
  }
}

let buffer = '';
let pending = 0;
let stdinEnded = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    pending++;
    void handleMessage(msg).finally(() => {
      pending--;
      if (stdinEnded && pending === 0) process.exit(0);
    });
  }
});
process.stdin.on('end', () => {
  stdinEnded = true;
  if (pending === 0) process.exit(0);
});

process.stderr.write(`[qubithost-mcp] ready (base ${BASE_URL})\n`);
