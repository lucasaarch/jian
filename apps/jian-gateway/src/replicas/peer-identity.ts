/**
 * Signs replica membership records and verifies the peer identity encoded in them.
 * The same installation key and namespace are required for peers to trust each other.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export function createReplicaIdentity(masterKey: string, namespace: string) {
  const signingKey = createHmac('sha256', Buffer.from(masterKey, 'base64'))
    .update(`jian:replicas:${namespace}`)
    .digest();
  const replicaId = randomUUID();

  function sign(value: string) {
    return createHmac('sha256', signingKey).update(value).digest('hex');
  }

  function createMember(origins: readonly string[]) {
    const advertisedAddress = `${replicaId}|${origins.join(',')}`;
    return `${sign(advertisedAddress)}|${advertisedAddress}`;
  }

  /** Trust a Redis destination only after verifying its signature over its ID and addresses. */
  function verifyPeer(member: string) {
    const [signature, peerId, addresses, ...extra] = member.split('|');
    if (!signature || !peerId || !addresses || extra.length || !/^[a-f0-9]{64}$/.test(signature)) {
      throw new Error('Invalid gateway replica.');
    }

    const expected = sign(`${peerId}|${addresses}`);
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      throw new Error('Invalid gateway replica.');
    }

    const [primary, ...alternates] = addresses.split(',');
    if (!primary) throw new Error('Gateway replica has no advertised address.');

    return { replicaId: peerId, primary, alternates };
  }

  /** Prove which replica is answering at an address before forwarding a bearer token. */
  function peerProof(challenge: string, peerId: string = replicaId) {
    return sign(`peer-proof:${peerId}:${challenge}`);
  }

  return {
    replicaId,
    membersKey: `jian:{${sign('namespace').slice(0, 24)}}:replicas`,
    createMember,
    peerProof,
    verifyPeer,
  };
}
