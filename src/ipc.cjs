'use strict';
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { dataDir, ipcDataDir } = require('./paths.cjs');

// 同一用户的所有 MCP 实例共用一条本机管道；不同测试目录必须落到不同的管道。
// 这里的摘要只是把长路径缩成 Windows/Unix 都放得下的名字，不用于认证。
const suffix = dir => createHash('sha256').update(dir).digest('hex').slice(0, 24);
const pipe = dir => '\\\\.\\pipe\\summon-hud-' + suffix(dir);
const endpoint =
  process.platform === 'win32'
    ? pipe(ipcDataDir())
    : path.join(os.tmpdir(), 'summon-hud-' + suffix(dataDir()) + '.sock');
// 只用于换版：旧版服务可能还在原管道上，不能绕过它的忙碌保护。
const previousEndpoint = process.platform === 'win32' ? pipe(dataDir()) : endpoint;
const ticket = path.join(dataDir(), 'ipc.ticket');
// Desk 和服务端使用同一上限，避免客户端传入超大值时两边的计时不一致。
const waitMs = (value) => Math.min(1800000, Math.max(0, Number(value ?? 20000) || 0));
const socketWaitMs = (ms) => Math.min(1900000, waitMs(ms) + 15000);
const clientTimeoutMs = ms => ms == null ? 60000 : Math.min(1900000, Math.max(60000, (Number(ms) || 0) + 15000));
module.exports = { endpoint, previousEndpoint, ticket, waitMs, socketWaitMs, clientTimeoutMs };
