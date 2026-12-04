use super::{SlotClaim, SlotOptions, slot_of};
use crate::{Database, InstanceId, StoreError, TenantId};

impl Database {
    /// One round for `me`, without publishing a routable address.
    ///
    /// Use [`Database::claim_slots_with_address`] for a gateway that forwards requests between
    /// instances.
    pub async fn claim_slots(
        &self,
        me: &InstanceId,
        options: &SlotOptions,
    ) -> Result<SlotClaim, StoreError> {
        self.claim_slots_with_address(me, "", options).await
    }

    /// The live, non-draining instance that serves `tenant`, unless it is `me`.
    ///
    /// The slot lease is the authority: an old heartbeat or an address left by a crash cannot
    /// route traffic after the lease expires, and a draining owner stops receiving new requests
    /// before it releases the lease.
    pub async fn slot_owner_address(
        &self,
        tenant: &TenantId,
        me: &InstanceId,
    ) -> Result<Option<String>, StoreError> {
        const ACTION: &str = "find a tenant's gateway instance";
        let mut tx = self.platform_tx(ACTION).await?;
        let address: Option<Option<String>> = sqlx::query_scalar(
            "SELECT instances.address FROM slot_leases \
             JOIN instances ON instances.id = slot_leases.owner \
             WHERE slot_leases.slot = $1 AND slot_leases.owner <> $2::text::uuid \
             AND slot_leases.expires_at > now() AND NOT instances.draining",
        )
        .bind(i32::from(slot_of(tenant).get()))
        .bind(me.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(address.flatten())
    }
}
