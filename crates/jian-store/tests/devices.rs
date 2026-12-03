//! A tenant's phones as a list: paged in the order they were made, and only its own.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_testkit::{TestDb, TwoTenants};

#[tokio::test]
async fn list_devices_pages_in_creation_order() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, ctx) = (&test.db, &tenants.a.ctx);
    // The seed already made one phone; three more follow it.
    let mut made = vec![tenants.a.device.id.clone()];
    for name in ["second", "third", "fourth"] {
        made.push(db.issue_device(ctx, name).await.unwrap().0.id);
    }

    let first = db.list_devices(ctx, None, 3).await.unwrap();
    assert_eq!(ids(&first.items), made[..3]);
    let next = first.next.expect("a page after the first");
    let second = db.list_devices(ctx, Some(next), 3).await.unwrap();
    assert_eq!(ids(&second.items), made[3..]);
    assert_eq!(second.next, None);

    // A limit of 0 still answers one row, and one above the maximum is clamped, not refused.
    assert_eq!(db.list_devices(ctx, None, 0).await.unwrap().items.len(), 1);
    assert_eq!(
        db.list_devices(ctx, None, 10_000)
            .await
            .unwrap()
            .items
            .len(),
        4
    );
}

#[tokio::test]
async fn list_devices_never_returns_another_tenants_phones() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    for (actor, victim) in tenants.crossings() {
        // With or without a cursor, only the actor's own phone is there.
        for after in [None, Some(0)] {
            let page = test.db.list_devices(&actor.ctx, after, 100).await.unwrap();
            assert_eq!(ids(&page.items), std::slice::from_ref(&actor.device.id));
            assert!(
                page.items
                    .iter()
                    .all(|device| device.id != victim.device.id)
            );
        }
    }
}

fn ids(devices: &[jian_store::Device]) -> Vec<String> {
    devices.iter().map(|device| device.id.clone()).collect()
}
