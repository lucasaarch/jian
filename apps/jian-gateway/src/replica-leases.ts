// Matches core-rust's jian_store::slot_of. Changing the hash or slot count
// would let rolling versions assign the same tenant to different owners.
export function tenantSlot(tenantId: string) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(tenantId)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return Number((hash ^ (hash >> 32n)) & 1023n);
}

const liveMembers = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
`;

// One atomic decision across all ingress nodes. Rendezvous hashing only runs
// for vacant slots. Adding a replica never displaces an active session.
export const locateSlot =
  liveMembers +
  `
local owner = redis.call('GET', KEYS[2])
if not owner or not redis.call('ZSCORE', KEYS[1], owner) then
  local best = ''
  owner = nil
  for _, member in ipairs(redis.call('ZRANGE', KEYS[1], 0, -1)) do
    if not redis.call('ZSCORE', KEYS[3], member) then
      local score = redis.sha1hex(KEYS[2] .. member)
      if score > best then best = score owner = member end
    end
  end
  if not owner then return nil end
  redis.call('SET', KEYS[2], owner, 'PX', ARGV[2])
elseif owner == ARGV[1] then
  redis.call('PEXPIRE', KEYS[2], ARGV[2])
end
return {owner, redis.call('PTTL', KEYS[2])}
`;

// Only the owner may extend a lease. A partitioned process cannot resurrect
// its old streams by renewing after another replica has taken over.
export const renewSlots =
  liveMembers +
  `
local alive = redis.call('ZSCORE', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[1], now + ARGV[2], ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[2] * 2)
local lost = {}
for i = 2, #KEYS do
  if alive and redis.call('GET', KEYS[i]) == ARGV[1] then
    redis.call('PEXPIRE', KEYS[i], ARGV[2])
  else
    table.insert(lost, i - 1)
  end
end
return lost
`;

// Draining replicas can finish existing turns (including tool replies).
// Expire markers even if the process dies during shutdown.
export const drainMember =
  liveMembers +
  `
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
redis.call('ZADD', KEYS[2], now + ARGV[2], ARGV[1])
redis.call('PEXPIRE', KEYS[2], ARGV[2])
`;

export const leaveCluster = `
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('PUBLISH', KEYS[1], ARGV[1])
`;
