#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const state = path.join(os.homedir(), '.local', 'state', 'qrole');

function isFollower(sid) {
  try {
    return JSON.parse(fs.readFileSync(path.join(state, 'members', `${sid}.json`), 'utf8')).role === 'follower';
  } catch {
    return false;
  }
}

let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  try {
    const ev = JSON.parse(input);
    if (ev.notification_type === 'idle_prompt') return;
    const sid = ev.session_id;
    if (!/^[A-Za-z0-9._-]+$/.test(sid || '') || !isFollower(sid)) return;
    const dir = path.join(state, 'asks');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sid}.json`);
    const tmp = `${file}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ ts: Date.now(), type: ev.notification_type || '', message: ev.message || '' }));
    fs.renameSync(tmp, file);
  } catch {}
});
