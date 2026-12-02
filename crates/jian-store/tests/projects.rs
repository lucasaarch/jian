//! Projects against a real Postgres and a real directory: another home finds nothing of a project
//! on every call, a thread being in one project at most,
//! files whose bytes live on disk, the disk quota, and what a conversation in a project is told.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::ThreadKind;
use jian_store::{
    AccountId, Agent, Database, DiskBlobs, MAX_PROJECT_FILE_BYTES, NewAgent, NewProject, NewThread,
    Project, ProjectFileId, ProjectId, ProjectPatch, Quotas, StoreError, Thread,
};
use jian_testkit::{Side, TestDb, TwoTenants};

fn owner(side: &Side) -> AccountId {
    side.admin.account_id.clone()
}

async fn agent(db: &Database, side: &Side) -> Agent {
    db.create_agent(
        &side.ctx,
        &owner(side),
        &NewAgent {
            name: "helper".to_owned(),
            description: String::new(),
            role: None,
            instructions: String::new(),
            avatar: None,
        },
    )
    .await
    .unwrap()
}

/// A direct chat of `by` alone with the agent.
async fn chat(db: &Database, side: &Side, by: &AccountId, agent: &Agent) -> Thread {
    db.create_thread(
        &side.ctx,
        by,
        &NewThread {
            kind: ThreadKind::Dm,
            title: None,
            agents: vec![agent.id.clone()],
        },
    )
    .await
    .unwrap()
    .unwrap()
}

async fn project(db: &Database, side: &Side) -> Project {
    db.create_project(&side.ctx, &owner(side), &NewProject::named("Website"))
        .await
        .unwrap()
}

fn files_on_disk(test: &TestDb, side: &Side) -> Vec<String> {
    let dir = DiskBlobs::new(test.blobs_dir()).tenant_dir(side.ctx.id());
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[tokio::test]
async fn another_home_finds_nothing_of_a_project_on_every_call() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let side = &tenants.a;
    let member = owner(side);
    let a = agent(db, side).await;
    let mine = chat(db, side, &member, &a).await;
    let made = project(db, side).await;
    let ctx = &side.ctx;
    let file = db
        .add_project_file(
            ctx,
            &member,
            &made.id,
            "notes.md",
            Some("text/markdown"),
            b"hi",
        )
        .await
        .unwrap()
        .unwrap();
    let repo = db
        .add_project_repository(ctx, &made.id, "https://example.test/a/b.git", None)
        .await
        .unwrap()
        .unwrap();
    db.set_thread_project(ctx, &mine.id, Some(&made.id))
        .await
        .unwrap()
        .unwrap();

    // Every call from the other home is "not found", never "denied", which would say it exists.
    let other = &tenants.b;
    let (octx, outsider) = (&other.ctx, owner(other));
    let theirs = chat(db, other, &outsider, &agent(db, other).await).await;
    assert!(db.project(octx, &made.id).await.unwrap().is_none());
    assert!(
        db.list_projects(octx, None, 10)
            .await
            .unwrap()
            .items
            .is_empty()
    );
    let patch = ProjectPatch {
        name: Some("Mine now".to_owned()),
        ..ProjectPatch::default()
    };
    assert!(
        db.update_project(octx, &made.id, &patch)
            .await
            .unwrap()
            .is_none()
    );
    assert!(!db.delete_project(octx, &made.id).await.unwrap());
    assert!(
        db.list_project_files(octx, &made.id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        db.add_project_file(octx, &outsider, &made.id, "x.txt", None, b"x")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        db.read_project_file(octx, &made.id, &file.id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        !db.delete_project_file(octx, &made.id, &file.id)
            .await
            .unwrap()
    );
    assert!(
        db.add_project_repository(octx, &made.id, "https://example.test/c.git", None)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        !db.remove_project_repository(octx, &made.id, &repo.id)
            .await
            .unwrap()
    );
    assert!(
        db.list_project_threads(octx, &made.id, None, 10)
            .await
            .unwrap()
            .is_none()
    );
    // Neither home's thread moves into the other's project.
    assert!(
        db.set_thread_project(octx, &theirs.id, Some(&made.id))
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        db.set_thread_project(octx, &mine.id, None)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(files_on_disk(&test, side).len(), 1);
    // At home, it is all there.
    assert!(db.project(ctx, &made.id).await.unwrap().is_some());
    assert_eq!(
        db.list_project_threads(ctx, &made.id, None, 10)
            .await
            .unwrap()
            .unwrap()
            .items
            .len(),
        1
    );
    test.stop().await;
}

#[tokio::test]
async fn a_thread_enters_switches_and_leaves_and_is_never_in_two() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let side = &tenants.a;
    let ctx = &side.ctx;
    let member = owner(side);
    let a = agent(db, side).await;
    let thread = chat(db, side, &member, &a).await;
    let one = project(db, side).await;
    let two = project(db, side).await;
    let in_project = |p: &ProjectId| {
        let p = p.clone();
        async move {
            db.list_project_threads(ctx, &p, None, 10)
                .await
                .unwrap()
                .unwrap()
                .items
                .len()
        }
    };

    let moved = db
        .set_thread_project(ctx, &thread.id, Some(&one.id))
        .await
        .unwrap()
        .unwrap();
    assert_eq!((moved.from, moved.to), (None, Some(one.id.clone())));
    assert_eq!(
        (in_project(&one.id).await, in_project(&two.id).await),
        (1, 0)
    );

    let moved = db
        .set_thread_project(ctx, &thread.id, Some(&two.id))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (moved.from, moved.to),
        (Some(one.id.clone()), Some(two.id.clone()))
    );
    assert_eq!(
        (in_project(&one.id).await, in_project(&two.id).await),
        (0, 1)
    );
    let now = db.thread_project(ctx, &thread.id).await.unwrap();
    assert_eq!(now.unwrap().unwrap().id, two.id);

    let moved = db
        .set_thread_project(ctx, &thread.id, None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!((moved.from, moved.to), (Some(two.id.clone()), None));
    assert_eq!(
        (in_project(&one.id).await, in_project(&two.id).await),
        (0, 0)
    );
    assert!(
        db.thread_project(ctx, &thread.id)
            .await
            .unwrap()
            .unwrap()
            .is_none()
    );

    // Deleting a project ends the link; the thread stays.
    db.set_thread_project(ctx, &thread.id, Some(&one.id))
        .await
        .unwrap()
        .unwrap();
    assert!(db.delete_project(ctx, &one.id).await.unwrap());
    assert!(db.thread(ctx, &thread.id).await.unwrap().is_some());
    assert!(
        db.thread_project(ctx, &thread.id)
            .await
            .unwrap()
            .unwrap()
            .is_none()
    );
    // A project that does not exist is "not found", and the thread is where it was.
    db.set_thread_project(ctx, &thread.id, Some(&two.id))
        .await
        .unwrap()
        .unwrap();
    assert!(
        db.set_thread_project(ctx, &thread.id, Some(&ProjectId::new("prj_never")))
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(in_project(&two.id).await, 1);
    test.stop().await;
}

#[tokio::test]
async fn a_file_keeps_its_bytes_on_disk_and_leaves_with_its_row() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let side = &tenants.a;
    let ctx = &side.ctx;
    let member = owner(side);
    let made = project(db, side).await;

    // The bytes come back the same, and the hash is the one of "abc", computed by the store.
    let file = db
        .add_project_file(
            ctx,
            &member,
            &made.id,
            "abc.bin",
            Some("Text/Plain; charset=utf-8"),
            b"abc",
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        file.sha256,
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!((file.size_bytes, file.mime.as_str()), (3, "text/plain"));
    let (row, bytes) = db
        .read_project_file(ctx, &made.id, &file.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!((row, bytes), (file.clone(), b"abc".to_vec()));
    assert_eq!(files_on_disk(&test, side).len(), 1);
    // A hostile media type is a plain download.
    let odd = db
        .add_project_file(
            ctx,
            &member,
            &made.id,
            "odd",
            Some("x\r\nSet-Cookie: a=b"),
            b"",
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(odd.mime, "application/octet-stream");

    // A name is a label: a path in it cuts down to its last segment, and nothing lands outside
    // the tenant's directory or under that name.
    let sneaky = db
        .add_project_file(ctx, &member, &made.id, "../../../etc/passwd", None, b"x")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sneaky.name, "passwd");
    let on_disk = files_on_disk(&test, side);
    assert_eq!(on_disk.len(), 3);
    assert!(on_disk.iter().all(|n| n != "passwd" && !n.contains('.')));
    for bad in ["..", ".", "", "  ", "a\u{0}b", "dir/"] {
        assert!(
            matches!(
                db.add_project_file(ctx, &member, &made.id, bad, None, b"x")
                    .await,
                Err(StoreError::InvalidWorkspace(_))
            ),
            "{bad:?}"
        );
    }

    // Over the limit is a clear error, and nothing is written.
    let big = vec![0_u8; usize::try_from(MAX_PROJECT_FILE_BYTES).unwrap() + 1];
    match db
        .add_project_file(ctx, &member, &made.id, "big", None, &big)
        .await
    {
        Err(StoreError::FileTooLarge { max }) => assert_eq!(max, MAX_PROJECT_FILE_BYTES),
        other => panic!("{other:?}"),
    }
    assert_eq!(files_on_disk(&test, side).len(), 3);
    assert_eq!(
        db.list_project_files(ctx, &made.id)
            .await
            .unwrap()
            .unwrap()
            .len(),
        3
    );

    // Another file id, or another project's, finds nothing.
    let elsewhere = project(db, side).await;
    assert!(
        db.read_project_file(ctx, &elsewhere.id, &file.id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        !db.delete_project_file(ctx, &made.id, &ProjectFileId::new("pfl_never"))
            .await
            .unwrap()
    );

    // Deleting a file removes its bytes from the disk; deleting the project removes the rest.
    assert!(
        db.delete_project_file(ctx, &made.id, &file.id)
            .await
            .unwrap()
    );
    assert_eq!(files_on_disk(&test, side).len(), 2);
    assert!(db.delete_project(ctx, &made.id).await.unwrap());
    assert!(files_on_disk(&test, side).is_empty());
    test.stop().await;
}

#[tokio::test]
async fn files_count_against_the_disk_quota() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let side = &tenants.a;
    let ctx = &side.ctx;
    let member = owner(side);
    let made = project(db, side).await;
    let before = db.disk_bytes(ctx).await.unwrap();
    db.add_project_file(ctx, &member, &made.id, "a.bin", None, &[7_u8; 1000])
        .await
        .unwrap()
        .unwrap();
    assert!(db.disk_bytes(ctx).await.unwrap() >= before + 1000);

    // Room for little more than it has now: a small file fits, a large one is refused, and a
    // refused file leaves nothing on the disk.
    let used = db.disk_bytes(ctx).await.unwrap();
    db.set_quotas(
        ctx,
        &Quotas {
            disk_bytes: Some(used + 100_000),
            ..Quotas::default()
        },
    )
    .await
    .unwrap();
    db.add_project_file(ctx, &member, &made.id, "small", None, &[1_u8; 10])
        .await
        .unwrap()
        .unwrap();
    let on_disk = files_on_disk(&test, side).len();
    assert!(matches!(
        db.add_project_file(ctx, &member, &made.id, "large", None, &vec![1_u8; 200_000])
            .await,
        Err(StoreError::QuotaExceeded("disk"))
    ));
    assert_eq!(files_on_disk(&test, side).len(), on_disk);
    // Another tenant's quota and files are its own.
    assert!(db.disk_bytes(&tenants.b.ctx).await.unwrap() < used);
    test.stop().await;
}

#[tokio::test]
async fn a_conversation_in_a_project_is_told_its_instructions_and_files() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let side = &tenants.a;
    let ctx = &side.ctx;
    let member = owner(side);
    let a = agent(db, side).await;
    let thread = chat(db, side, &member, &a).await;
    assert!(db.project_context(ctx, &thread.id).await.unwrap().is_none());

    let mut new = NewProject::named("Site");
    new.instructions = "Use British spelling".to_owned();
    let made = db.create_project(ctx, &member, &new).await.unwrap();
    db.add_project_file(ctx, &member, &made.id, "brief.md", None, b"# Brief")
        .await
        .unwrap()
        .unwrap();
    db.add_project_repository(
        ctx,
        &made.id,
        "https://example.test/a/site.git",
        Some("main"),
    )
    .await
    .unwrap()
    .unwrap();
    db.set_thread_project(ctx, &thread.id, Some(&made.id))
        .await
        .unwrap()
        .unwrap();
    let told = db.project_context(ctx, &thread.id).await.unwrap().unwrap();
    assert_eq!(told.project.instructions, "Use British spelling");
    assert_eq!(
        told.files
            .iter()
            .map(|f| f.name.as_str())
            .collect::<Vec<_>>(),
        ["brief.md"]
    );
    assert_eq!(
        told.project.repositories[0].default_branch.as_deref(),
        Some("main")
    );

    db.set_thread_project(ctx, &thread.id, None)
        .await
        .unwrap()
        .unwrap();
    assert!(db.project_context(ctx, &thread.id).await.unwrap().is_none());
    test.stop().await;
}

#[tokio::test]
async fn without_file_storage_a_file_is_refused_and_the_rest_works() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let bare = Database::open(jian_store::DatabaseSource::External(test.url.clone()))
        .await
        .unwrap();
    let member = owner(&side);
    let ctx = bare.tenant(side.id.clone()).await.unwrap();
    let made = bare
        .create_project(&ctx, &member, &NewProject::named("No files"))
        .await
        .unwrap();
    assert!(matches!(
        bare.add_project_file(&ctx, &member, &made.id, "a", None, b"a")
            .await,
        Err(StoreError::NoFileStorage)
    ));
    bare.close().await.unwrap();
    test.stop().await;
}
