import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { Client, Events, GatewayDispatchEvents, GatewayIntentBits, GatewayOpcodes, Status } from 'discord.js';
import type { ClientUser, Guild, WebSocketShard } from 'discord.js';
import { watchGateway } from '../src/gateway-watchdog.ts';

function gateway({ mock }: TestContext) {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  client.user = { id: '100' } as ClientUser;
  const actions: [number, number][] = [];
  let now = 0;
  watchGateway(client, 30_000, (shard, silentMs) => actions.push([shard, silentMs]), () => now);
  return {
    actions,
    shard(id: number, withGuild = true) {
      const send = mock.fn<WebSocketShard['send']>(() => {});
      const shard = { status: Status.Ready, lastPingTimestamp: -1, send };
      client.ws.shards.set(id, shard as unknown as WebSocketShard);
      if (withGuild) {
        const guildId = String(200 + id);
        client.guilds.cache.set(guildId, { id: guildId, shardId: id, available: true } as Guild);
      }
      return shard;
    },
    advance(ms: number) {
      now += ms;
      mock.timers.tick(ms);
    },
    dispatch(shardId: number, type = GatewayDispatchEvents.ThreadUpdate) {
      client.emit(Events.Raw, { op: GatewayOpcodes.Dispatch, t: type }, shardId);
    },
  };
}

test('a quiet shard that answers the probe stays up and gets a fresh deadline', (t) => {
  const { actions, shard, advance, dispatch } = gateway(t);
  const ready = shard(0);
  dispatch(0, GatewayDispatchEvents.Ready);
  advance(25_000);
  ready.lastPingTimestamp = 100;
  advance(5_000);
  assert.deepEqual(actions, []);
  assert.deepEqual(ready.send.mock.calls[0]?.arguments, [{
    op: GatewayOpcodes.RequestGuildMembers,
    d: { guild_id: '200', user_ids: ['100'] },
  }]);

  advance(5_000);
  dispatch(0, GatewayDispatchEvents.GuildMembersChunk);
  ready.lastPingTimestamp = 200;
  advance(25_000);
  assert.deepEqual(actions, []);
  assert.equal(ready.send.mock.callCount(), 1);

  ready.lastPingTimestamp = 300;
  advance(5_000);
  assert.equal(ready.send.mock.callCount(), 2);
  dispatch(0, GatewayDispatchEvents.GuildMembersChunk);
  assert.deepEqual(actions, []);
});

test('a stuck shard with fresh ACKs but no dispatch exits once after the probe deadline', (t) => {
  const { actions, shard, advance, dispatch } = gateway(t);
  const silent = shard(0);
  const active = shard(1);
  dispatch(0);
  advance(5_000);
  silent.lastPingTimestamp = 100;
  advance(5_000);
  advance(25_000);
  active.lastPingTimestamp = 200;
  dispatch(1);
  advance(5_000);
  assert.deepEqual(actions, []);
  assert.equal(silent.send.mock.callCount(), 0);

  // The heartbeat timestamp can step backwards; the silence clock does not.
  silent.lastPingTimestamp = 50;
  advance(5_000);
  assert.deepEqual(actions, []);
  assert.equal(silent.send.mock.callCount(), 1);
  silent.lastPingTimestamp = 300;
  dispatch(1, GatewayDispatchEvents.GuildMembersChunk);
  advance(10_000);
  assert.deepEqual(actions, []);
  assert.equal(silent.send.mock.callCount(), 1);

  advance(5_000);
  assert.deepEqual(actions, [[0, 60_000]]);
  silent.lastPingTimestamp = 400;
  advance(20_000);
  assert.deepEqual(actions, [[0, 60_000]]);
});

test('a non-message dispatch resets the silence deadline', (t) => {
  const { actions, shard, advance, dispatch } = gateway(t);
  const ready = shard(0);
  dispatch(0);
  advance(25_000);
  dispatch(0);
  ready.lastPingTimestamp = 100;
  advance(10_000);
  assert.deepEqual(actions, []);
  assert.equal(ready.send.mock.callCount(), 0);

  ready.lastPingTimestamp = 200;
  advance(25_000);
  assert.equal(ready.send.mock.callCount(), 1);
  assert.deepEqual(actions, []);
});

test('a probe that cannot be sent triggers the existing exit callback', (t) => {
  const { actions, shard, advance, dispatch } = gateway(t);
  const ready = shard(0);
  ready.send.mock.mockImplementationOnce(() => { throw new Error('send failed'); });
  dispatch(0);
  advance(25_000);
  ready.lastPingTimestamp = 100;
  advance(5_000);
  assert.equal(ready.send.mock.callCount(), 1);
  assert.deepEqual(actions, [[0, 30_000]]);
});

test('a reconnecting shard stays under discord.js recovery even if an ACK arrives', (t) => {
  const { actions, shard, advance, dispatch } = gateway(t);
  const reconnecting = shard(0);
  dispatch(0);
  advance(35_000);
  reconnecting.status = Status.Connecting;
  reconnecting.lastPingTimestamp = 100;
  advance(5_000);
  assert.deepEqual(actions, []);
  assert.equal(reconnecting.send.mock.callCount(), 0);
});

test('a reconnect that starts during a probe stays under discord.js recovery', (t) => {
  const { actions, shard, advance, dispatch } = gateway(t);
  const ready = shard(0);
  dispatch(0);
  advance(25_000);
  ready.lastPingTimestamp = 100;
  advance(5_000);
  assert.equal(ready.send.mock.callCount(), 1);

  ready.status = Status.Connecting;
  advance(15_000);
  assert.deepEqual(actions, []);

  ready.status = Status.Ready;
  dispatch(0, GatewayDispatchEvents.Resumed);
  ready.lastPingTimestamp = 200;
  advance(5_000);
  assert.equal(ready.send.mock.callCount(), 1);
  assert.deepEqual(actions, []);
});

test('a shard without an available guild does not exit on silence alone', (t) => {
  const { actions, shard, advance, dispatch } = gateway(t);
  const ready = shard(0, false);
  dispatch(0);
  advance(25_000);
  ready.lastPingTimestamp = 100;
  advance(5_000);
  advance(15_000);
  assert.equal(ready.send.mock.callCount(), 0);
  assert.deepEqual(actions, []);
});
