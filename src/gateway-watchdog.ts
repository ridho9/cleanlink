import { Events, GatewayOpcodes, Status } from 'discord.js';
import type { Client } from 'discord.js';

const PROBE_TIMEOUT_MS = 15_000;

function logProbe(shardId: number, result: string) {
  console.log(`[gateway-watchdog] ${new Date().toISOString()} shard=${shardId} probe ${result}`);
}

/** Probe each ready shard for dispatch delivery while Discord still acknowledges heartbeats. */
export function watchGateway(
  client: Client,
  timeoutMs: number,
  onTimeout: (shardId: number, silentMs: number) => void,
  now = () => performance.now(),
) {
  const dispatchAt = new Map<number, number>();
  const lastHeartbeat = new Map<number, number>();
  const probes = new Map<number, NodeJS.Timeout>();

  function clearProbe(shardId: number) {
    const probe = probes.get(shardId);
    if (probe === undefined) return false;
    clearTimeout(probe);
    probes.delete(shardId);
    return true;
  }

  // discord.js emits Raw only for dispatches, including READY and RESUMED.
  client.on(Events.Raw, (_, shardId: number) => {
    dispatchAt.set(shardId, now());
    if (clearProbe(shardId)) logProbe(shardId, 'succeeded: received a dispatch');
  });

  const timer = setInterval(() => {
    for (const [shardId, shard] of client.ws.shards) {
      // discord.js changes lastPingTimestamp on ACK. Compare samples, not wall-clock age.
      const previous = lastHeartbeat.get(shardId);
      const heartbeat = shard.lastPingTimestamp;
      lastHeartbeat.set(shardId, heartbeat);
      if (shard.status !== Status.Ready || heartbeat === -1 || previous === undefined || heartbeat === previous) continue;

      const lastDispatch = dispatchAt.get(shardId);
      if (lastDispatch === undefined) continue;
      if (now() - lastDispatch < timeoutMs || probes.has(shardId)) continue;

      const guild = client.guilds.cache.find((guild) => guild.shardId === shardId && guild.available);
      const user = client.user;
      // Without a guild there is no read-only request that can prove dispatch delivery.
      if (!guild || !user) continue;

      const fail = (reason: string) => {
        if (!clearProbe(shardId)) return;
        if (shard.status !== Status.Ready) {
          logProbe(shardId, 'cancelled: shard is no longer ready');
          return;
        }
        logProbe(shardId, `failed: ${reason}`);
        clearInterval(timer);
        for (const otherShardId of probes.keys()) {
          clearProbe(otherShardId);
          logProbe(otherShardId, 'cancelled: watchdog is exiting');
        }
        onTimeout(shardId, now() - lastDispatch);
      };

      logProbe(shardId, 'started: requesting own guild member');
      probes.set(shardId, setTimeout(() => fail('no dispatch before the probe deadline'), PROBE_TIMEOUT_MS).unref());
      try {
        // An explicit user ID needs no GuildMembers intent. The reply is a dispatch;
        // any dispatch from this shard also proves delivery, so no nonce is needed.
        shard.send({ op: GatewayOpcodes.RequestGuildMembers, d: { guild_id: guild.id, user_ids: [user.id] } });
      } catch {
        fail('could not send the request');
        return;
      }
    }
  }, 5_000).unref();
}
