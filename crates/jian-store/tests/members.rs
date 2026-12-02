//! Roles and workspaces of an account against a real Postgres: that a workspace is never left
//! without an active admin, what an account's active memberships are, and how a disabled member
//! comes back: only by accepting an invitation.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use std::time::Duration;

use jian_store::{AddedMember, Database, NewMember, Role, StoreError, TenantCtx, TokenHash};
use support::{Server, tenant};

const TTL: Duration = Duration::from_secs(3600);

async fn migrated(server: &Server) -> Database {
    let db = server.connect().await;
    db.migrate().await.unwrap();
    db
}

async fn add(db: &Database, ctx: &TenantCtx, email: &str, role: Role) -> AddedMember {
    db.add_member(
        ctx,
        NewMember {
            email,
            name: None,
            role,
            invited_by: None,
            password_hash: Some("$argon2id$stand-in-for-a-hash"),
            must_change: false,
        },
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn the_last_admin_cannot_be_demoted_or_disabled() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let ctx = tenant(&db, "alpha").await;
    let a = add(&db, &ctx, "ada@example.test", Role::Admin)
        .await
        .member
        .account_id;
    add(&db, &ctx, "bo@example.test", Role::Member).await;

    assert!(matches!(
        db.set_member_role(&ctx, &a, Role::Member).await,
        Err(StoreError::LastAdmin)
    ));
    assert!(matches!(
        db.disable_member(&ctx, &a).await,
        Err(StoreError::LastAdmin)
    ));
    let kept = db.member(&ctx, &a).await.unwrap().unwrap();
    assert_eq!(kept.role, Role::Admin);
    assert!(!kept.disabled);
    server.stop().await;
}

#[tokio::test]
async fn an_admin_can_be_demoted_when_another_admin_remains() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let ctx = tenant(&db, "alpha").await;
    let a = add(&db, &ctx, "ada@example.test", Role::Admin)
        .await
        .member
        .account_id;
    let b = add(&db, &ctx, "bo@example.test", Role::Member)
        .await
        .member
        .account_id;

    assert_eq!(
        db.set_member_role(&ctx, &b, Role::Admin)
            .await
            .unwrap()
            .unwrap()
            .role,
        Role::Admin
    );
    assert_eq!(
        db.set_member_role(&ctx, &a, Role::Member)
            .await
            .unwrap()
            .unwrap()
            .role,
        Role::Member
    );
    // B is the last one again.
    assert!(matches!(
        db.disable_member(&ctx, &b).await,
        Err(StoreError::LastAdmin)
    ));
    assert!(
        db.set_member_role(&ctx, &a, Role::Admin)
            .await
            .unwrap()
            .is_some()
    );
    server.stop().await;
}

#[tokio::test]
async fn a_disabled_admin_does_not_count_as_one() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let ctx = tenant(&db, "alpha").await;
    let a = add(&db, &ctx, "ada@example.test", Role::Admin)
        .await
        .member
        .account_id;
    let b = add(&db, &ctx, "bo@example.test", Role::Admin)
        .await
        .member
        .account_id;

    db.disable_member(&ctx, &a).await.unwrap().unwrap();
    assert!(matches!(
        db.set_member_role(&ctx, &b, Role::Member).await,
        Err(StoreError::LastAdmin)
    ));
    assert!(matches!(
        db.disable_member(&ctx, &b).await,
        Err(StoreError::LastAdmin)
    ));
    // Disabling someone already disabled is still not an error.
    assert!(db.disable_member(&ctx, &a).await.unwrap().is_some());
    server.stop().await;
}

#[tokio::test]
async fn two_admins_demoted_at_once_leave_one() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let ctx = tenant(&db, "alpha").await;
    let a = add(&db, &ctx, "ada@example.test", Role::Admin)
        .await
        .member
        .account_id;
    let b = add(&db, &ctx, "bo@example.test", Role::Admin)
        .await
        .member
        .account_id;

    let (first, second) = tokio::join!(
        db.set_member_role(&ctx, &a, Role::Member),
        db.set_member_role(&ctx, &b, Role::Member),
    );
    assert_eq!(u8::from(first.is_ok()) + u8::from(second.is_ok()), 1);
    assert!(matches!(
        first.err().into_iter().chain(second.err()).next(),
        Some(StoreError::LastAdmin)
    ));
    let admins = db
        .list_members(&ctx, None, 10)
        .await
        .unwrap()
        .items
        .into_iter()
        .filter(|member| member.role == Role::Admin)
        .count();
    assert_eq!(admins, 1);
    server.stop().await;
}

#[tokio::test]
async fn set_member_role_finds_no_stranger() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let a = tenant(&db, "alpha").await;
    let b = tenant(&db, "beta").await;
    let in_b = add(&db, &b, "bo@example.test", Role::Admin)
        .await
        .member
        .account_id;
    assert!(
        db.set_member_role(&a, &in_b, Role::Member)
            .await
            .unwrap()
            .is_none()
    );
    server.stop().await;
}

#[tokio::test]
async fn account_tenants_lists_active_memberships_oldest_first() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let t1 = tenant(&db, "alpha").await;
    let t2 = tenant(&db, "beta").await;
    let t3 = tenant(&db, "gamma").await;
    // Others first, so the order is the membership's and not the tenant's.
    add(&db, &t3, "other@example.test", Role::Admin).await;
    let acc = add(&db, &t1, "pat@example.test", Role::Admin)
        .await
        .member
        .account_id;
    add(&db, &t2, "pat@example.test", Role::Member).await;
    add(&db, &t3, "pat@example.test", Role::Member).await;
    db.disable_member(&t3, &acc).await.unwrap().unwrap();

    assert_eq!(
        db.account_tenants(&acc).await.unwrap(),
        vec![
            (t1.id().clone(), Role::Admin),
            (t2.id().clone(), Role::Member)
        ]
    );
    server.stop().await;
}

#[tokio::test]
async fn a_disabled_member_invited_again_comes_back_on_accepting_with_the_invitations_role() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let ctx = tenant(&db, "alpha").await;
    let ada = add(&db, &ctx, "ada@example.test", Role::Admin)
        .await
        .member
        .account_id;
    let pat = add(&db, &ctx, "pat@example.test", Role::Member)
        .await
        .member
        .account_id;
    db.disable_member(&ctx, &pat).await.unwrap().unwrap();

    let invite = db
        .create_invite(&ctx, "pat@example.test", Role::Admin, Some(&ada), TTL)
        .await
        .unwrap();
    // The invitation alone brings nobody back: the person has to accept it.
    assert!(db.member(&ctx, &pat).await.unwrap().unwrap().disabled);
    assert_eq!(db.account_tenants(&pat).await.unwrap(), Vec::new());

    let accepted = db
        .accept_invite(&TokenHash::of(invite.token.expose()), None)
        .await
        .unwrap();
    assert!(!accepted.account_created);
    assert_eq!(accepted.tenant, *ctx.id());
    assert_eq!(accepted.member.account_id, pat);
    assert!(!accepted.member.disabled);
    assert_eq!(accepted.member.role, Role::Admin);
    assert_eq!(accepted.member.invited_by, Some(ada.clone()));
    assert_eq!(db.member(&ctx, &pat).await.unwrap(), Some(accepted.member));
    assert_eq!(
        db.account_tenants(&pat).await.unwrap(),
        vec![(ctx.id().clone(), Role::Admin)]
    );
    // Still one row: the member came back, nobody was added.
    assert_eq!(
        db.list_members(&ctx, None, 10).await.unwrap().items.len(),
        2
    );
    let session = db.start_session(&ctx, &pat, TTL).await.unwrap();
    assert!(
        db.authenticate(session.token.expose())
            .await
            .unwrap()
            .is_some()
    );

    // Active again, so another invitation is refused.
    assert!(matches!(
        db.create_invite(&ctx, "pat@example.test", Role::Member, None, TTL)
            .await,
        Err(StoreError::MemberExists)
    ));
    server.stop().await;
}

#[tokio::test]
async fn an_active_member_is_not_invited_and_a_disabled_account_does_not_come_back() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let ctx = tenant(&db, "alpha").await;
    add(&db, &ctx, "ada@example.test", Role::Admin).await;
    add(&db, &ctx, "bo@example.test", Role::Member).await;
    assert!(matches!(
        db.create_invite(&ctx, "BO@example.test", Role::Member, None, TTL)
            .await,
        Err(StoreError::MemberExists)
    ));
    assert_eq!(db.list_invites(&ctx).await.unwrap(), Vec::new());

    // Disabled in the workspace and as an account: invited, but the account is still refused,
    // and the invitation is not spent.
    let kim = add(&db, &ctx, "kim@example.test", Role::Member)
        .await
        .member
        .account_id;
    db.disable_member(&ctx, &kim).await.unwrap().unwrap();
    db.disable_account(&kim).await.unwrap().unwrap();
    let invite = db
        .create_invite(&ctx, "kim@example.test", Role::Member, None, TTL)
        .await
        .unwrap();
    assert!(matches!(
        db.accept_invite(&TokenHash::of(invite.token.expose()), None)
            .await,
        Err(StoreError::InvalidInvite)
    ));
    assert_eq!(db.list_invites(&ctx).await.unwrap().len(), 1);
    assert!(db.member(&ctx, &kim).await.unwrap().unwrap().disabled);
    server.stop().await;
}
