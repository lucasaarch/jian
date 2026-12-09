//! Artifacts against a real Postgres: versions (an agent's is never written over, a person's
//! edit is a new one), edits by exact text, what a run sees, an artifact outliving its thread,
//! and tenant isolation.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::{ArtifactKind, EditError, SourceEdit, ThreadKind};
use jian_store::{
    Agent, ArtifactActor, ArtifactAuthor, ArtifactFilter, ArtifactId, Database, NewAgent,
    NewArtifact, NewProject, NewThread, StoreError, TenantCtx, Thread,
};
use jian_testkit::{Side, TestDb, TwoTenants};

async fn agent(db: &Database, side: &Side) -> Agent {
    db.create_agent(
        &side.ctx,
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

async fn chat(db: &Database, side: &Side, agent: &Agent) -> Thread {
    db.create_thread(
        &side.ctx,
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

fn new(kind: ArtifactKind, content: &str) -> NewArtifact {
    NewArtifact {
        kind,
        title: "Plan".to_owned(),
        content: content.to_owned(),
        thread: None,
        project: None,
    }
}

fn edit(find: &str, replace: &str) -> SourceEdit {
    SourceEdit {
        find: find.to_owned(),
        replace: replace.to_owned(),
    }
}

async fn forget_thread(db: &Database, ctx: &TenantCtx, thread: &Thread) {
    let mut tx = db.begin(ctx).await.unwrap();
    sqlx::query("DELETE FROM threads WHERE id = $1")
        .bind(thread.id.as_str())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn versions_are_kept_and_an_agents_is_never_written_over() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let ctx = &side.ctx;
    let helper = agent(db, side).await;
    let thread = chat(db, side, &helper).await;
    let run = ArtifactActor::Run {
        thread: &thread.id,
        agent: &helper.id,
    };

    let (artifact, first) = db
        .create_artifact(
            ctx,
            run,
            &new(ArtifactKind::Markdown, "# Plan\nstep one\nstep two"),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(artifact.version, 1);
    assert_eq!(artifact.thread.as_ref(), Some(&thread.id));
    assert_eq!(
        artifact.created_by,
        ArtifactAuthor::Agent(helper.id.clone())
    );
    assert_eq!(first.author, ArtifactAuthor::Agent(helper.id.clone()));
    let id = &artifact.id;

    // An edit is a new version; a find that is not exact once is refused with nothing written.
    let second = db
        .edit_artifact(ctx, run, id, &[edit("step one", "step 1")])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (second.version, second.content.as_str()),
        (2, "# Plan\nstep 1\nstep two")
    );
    match db.edit_artifact(ctx, run, id, &[edit("step", "x")]).await {
        Err(StoreError::Edit(EditError::Ambiguous { places: 2, .. })) => {}
        other => panic!("{other:?}"),
    }
    match db
        .edit_artifact(ctx, run, id, &[edit("step 1", "a"), edit("nope", "b")])
        .await
    {
        Err(StoreError::Edit(EditError::Missing { which: 2, of: 2 })) => {}
        other => panic!("{other:?}"),
    }
    let too_big = "x".repeat(jian_core::MAX_ARTIFACT_CHARS);
    assert!(matches!(
        db.edit_artifact(ctx, run, id, &[edit("# Plan", &too_big)])
            .await,
        Err(StoreError::InvalidWorkspace(_))
    ));
    assert_eq!(
        db.artifact_versions(ctx, run, id)
            .await
            .unwrap()
            .unwrap()
            .len(),
        2
    );

    // A member's save is a version by the member; the same text is no change at all.
    let mine = db
        .save_artifact(ctx, id, "# Plan\nmine", Some("stretch-0001"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(mine.version, 3);
    assert_eq!(mine.author, ArtifactAuthor::Owner);
    let same = db
        .save_artifact(ctx, id, "# Plan\nmine", Some("stretch-0001"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(same.version, 3);
    // The same stretch rewrites its own version while it is the latest.
    let typed = db
        .save_artifact(ctx, id, "# Plan\nmine, longer", Some("stretch-0001"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (typed.version, typed.content.as_str()),
        (3, "# Plan\nmine, longer")
    );
    // Another key is another stretch, and no key never joins one.
    let other = db
        .save_artifact(ctx, id, "# Plan\nother", Some("stretch-0002"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(other.version, 4);
    let bare = db
        .save_artifact(ctx, id, "# Plan\nbare", None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(bare.version, 5);

    // The agent's version 2 is where it was, and a save with a key never rewrites an agent's
    // latest: it lands on top.
    let agents_turn = db
        .edit_artifact(ctx, run, id, &[edit("bare", "agent")])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(agents_turn.version, 6);
    let over = db
        .save_artifact(ctx, id, "# Plan\nmember again", Some("stretch-0002"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(over.version, 7);
    let kept = db
        .artifact_version(ctx, run, id, Some(6))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kept.content, "# Plan\nagent");
    let old = db
        .artifact_version(ctx, run, id, Some(1))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(old.content, "# Plan\nstep one\nstep two");
    let infos = db.artifact_versions(ctx, run, id).await.unwrap().unwrap();
    assert_eq!(
        infos.iter().map(|v| v.version).collect::<Vec<_>>(),
        [1, 2, 3, 4, 5, 6, 7]
    );
    assert_eq!(db.artifact(ctx, run, id).await.unwrap().unwrap().version, 7);
    assert_eq!(
        db.artifact_version(ctx, run, id, Some(99)).await.unwrap(),
        None
    );
}

#[tokio::test]
async fn a_react_component_keeps_what_it_declares_as_tweaks() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let ctx = &side.ctx;
    let code = "export const tweaks = { title: \"Hi\", size: { type: \"number\", default: 16 } };\nexport default function A({ title }) { return <h1>{title}</h1>; }";

    let (react, version) = db
        .create_artifact(ctx, ArtifactActor::Owner, &new(ArtifactKind::React, code))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        version.tweaks.as_deref(),
        Some("{ title: \"Hi\", size: { type: \"number\", default: 16 } }")
    );
    let changed = db
        .save_artifact(ctx, &react.id, &code.replace("\"Hi\"", "\"Yo\""), None)
        .await
        .unwrap()
        .unwrap();
    assert!(changed.tweaks.unwrap().contains("\"Yo\""));
    let (_, plain) = db
        .create_artifact(
            ctx,
            ArtifactActor::Owner,
            &new(ArtifactKind::Markdown, code),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(plain.tweaks, None, "only a component declares tweaks");
}

#[tokio::test]
async fn deleting_the_thread_keeps_the_artifact_without_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let ctx = &side.ctx;
    let helper = agent(db, side).await;
    let thread = chat(db, side, &helper).await;
    let project = db
        .create_project(ctx, &NewProject::named("Shared"))
        .await
        .unwrap();
    db.set_thread_project(ctx, &thread.id, Some(&project.id))
        .await
        .unwrap();

    let mut made = new(ArtifactKind::Html, "<p>hi</p>");
    made.thread = Some(thread.id.clone());
    let me = ArtifactActor::Owner;
    let (in_project, _) = db.create_artifact(ctx, me, &made).await.unwrap().unwrap();
    assert_eq!(in_project.project.as_ref(), Some(&project.id));
    // The thread's project: kept by the artifact.
    db.set_thread_project(ctx, &thread.id, None).await.unwrap();
    let (loose, _) = db.create_artifact(ctx, me, &made).await.unwrap().unwrap();
    assert_eq!(loose.project, None);

    forget_thread(db, ctx, &thread).await;

    let kept = db
        .artifact(ctx, me, &in_project.id)
        .await
        .unwrap()
        .expect("it outlives its thread");
    assert_eq!(
        (kept.thread, kept.project.as_ref()),
        (None, Some(&project.id))
    );
    // Whoever is signed in sees the one in no thread and no project too.
    assert!(sees(db, ctx, ArtifactActor::Owner, &loose.id).await);
}

#[tokio::test]
async fn a_run_sees_the_artifacts_of_its_thread_and_project_and_the_owner_sees_all() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let ctx = &side.ctx;
    let helper = agent(db, side).await;
    let mine = chat(db, side, &helper).await;
    let theirs = chat(db, side, &helper).await;
    let project = db
        .create_project(ctx, &NewProject::named("Mine"))
        .await
        .unwrap();

    // A thread or project that is not there is not found.
    let mut nowhere = new(ArtifactKind::Markdown, "x");
    nowhere.thread = Some(jian_store::ThreadId::new("thr_never"));
    assert_eq!(
        db.create_artifact(ctx, ArtifactActor::Owner, &nowhere)
            .await
            .unwrap(),
        None
    );

    let run_mine = ArtifactActor::Run {
        thread: &mine.id,
        agent: &helper.id,
    };
    let run_theirs = ArtifactActor::Run {
        thread: &theirs.id,
        agent: &helper.id,
    };
    let (in_thread, _) = db
        .create_artifact(ctx, run_mine, &new(ArtifactKind::Markdown, "mine"))
        .await
        .unwrap()
        .unwrap();
    let mut in_project = new(ArtifactKind::Markdown, "x");
    in_project.project = Some(project.id.clone());
    let (in_project, _) = db
        .create_artifact(ctx, ArtifactActor::Owner, &in_project)
        .await
        .unwrap()
        .unwrap();
    let id = &in_thread.id;

    // The owner sees both, whoever made them.
    assert!(sees(db, ctx, ArtifactActor::Owner, id).await);
    assert!(sees(db, ctx, ArtifactActor::Owner, &in_project.id).await);

    // A run sees its own thread and its project, never another thread's artifact.
    assert!(sees(db, ctx, run_mine, id).await);
    assert!(!sees(db, ctx, run_theirs, id).await);
    assert_eq!(
        db.edit_artifact(ctx, run_theirs, id, &[edit("mine", "x")])
            .await
            .unwrap(),
        None
    );
    assert!(!sees(db, ctx, run_mine, &in_project.id).await);
    db.set_thread_project(ctx, &mine.id, Some(&project.id))
        .await
        .unwrap();
    assert!(
        sees(db, ctx, run_mine, &in_project.id).await,
        "its thread's project"
    );

    // The home's list, by thread and by project.
    let by_thread = db
        .list_artifacts(
            ctx,
            ArtifactActor::Owner,
            &ArtifactFilter {
                thread: Some(mine.id.clone()),
                ..ArtifactFilter::default()
            },
            None,
            50,
        )
        .await
        .unwrap();
    assert_eq!(by_thread.items.len(), 1);
    let by_project = db
        .list_artifacts(
            ctx,
            ArtifactActor::Owner,
            &ArtifactFilter {
                project: Some(project.id.clone()),
                ..ArtifactFilter::default()
            },
            None,
            50,
        )
        .await
        .unwrap();
    assert_eq!(by_project.items.len(), 1);
    assert_eq!(by_project.items[0].id, in_project.id);
}

#[tokio::test]
async fn a_run_manages_only_artifacts_and_folders_of_its_thread_or_project() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let ctx = &side.ctx;
    let helper = agent(db, side).await;
    let in_project = chat(db, side, &helper).await;
    let other_project_thread = chat(db, side, &helper).await;
    let elsewhere = chat(db, side, &helper).await;
    let project = db
        .create_project(ctx, &NewProject::named("Shared work"))
        .await
        .unwrap();
    db.set_thread_project(ctx, &in_project.id, Some(&project.id))
        .await
        .unwrap();
    db.set_thread_project(ctx, &other_project_thread.id, Some(&project.id))
        .await
        .unwrap();
    let project_run = ArtifactActor::Run {
        thread: &in_project.id,
        agent: &helper.id,
    };
    let same_project_run = ArtifactActor::Run {
        thread: &other_project_thread.id,
        agent: &helper.id,
    };
    let elsewhere_run = ArtifactActor::Run {
        thread: &elsewhere.id,
        agent: &helper.id,
    };

    let global_folder = db
        .create_artifact_folder(ctx, "Owner folder")
        .await
        .unwrap();
    let project_folder = db
        .create_artifact_folder_for(ctx, project_run, "Project folder")
        .await
        .unwrap();
    let thread_folder = db
        .create_artifact_folder_for(ctx, elsewhere_run, "Private folder")
        .await
        .unwrap();

    let project_folders = db
        .list_artifact_folders_for(ctx, project_run)
        .await
        .unwrap();
    assert_eq!(
        project_folders
            .iter()
            .map(|folder| folder.name.as_str())
            .collect::<Vec<_>>(),
        ["Project folder"]
    );
    assert_eq!(
        db.list_artifact_folders_for(ctx, same_project_run)
            .await
            .unwrap()
            .iter()
            .map(|folder| folder.id.clone())
            .collect::<Vec<_>>(),
        std::slice::from_ref(&project_folder.id)
    );
    assert!(
        db.rename_artifact_folder_for(ctx, project_run, &global_folder.id, "Changed")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        !db.delete_artifact_folder_for(ctx, project_run, &thread_folder.id)
            .await
            .unwrap()
    );

    let (visible, _) = db
        .create_artifact(
            ctx,
            project_run,
            &new(ArtifactKind::Markdown, "project artifact"),
        )
        .await
        .unwrap()
        .unwrap();
    let (hidden, _) = db
        .create_artifact(
            ctx,
            elsewhere_run,
            &new(ArtifactKind::Markdown, "private artifact"),
        )
        .await
        .unwrap()
        .unwrap();
    assert!(
        db.rename_artifact_for(ctx, project_run, &hidden.id, "No access")
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        db.duplicate_artifact_for(ctx, project_run, &hidden.id)
            .await
            .unwrap(),
        None
    );
    assert_eq!(
        db.pin_artifact_for(ctx, project_run, &hidden.id, true)
            .await
            .unwrap(),
        None
    );
    assert!(
        !db.delete_artifact_for(ctx, project_run, &hidden.id)
            .await
            .unwrap()
    );
    assert_eq!(
        db.list_artifacts(ctx, project_run, &ArtifactFilter::default(), None, 50)
            .await
            .unwrap()
            .items
            .iter()
            .map(|artifact| artifact.id.clone())
            .collect::<Vec<_>>(),
        std::slice::from_ref(&visible.id)
    );

    // The owner can place an out-of-scope artifact in a scoped folder; a run must then hide that
    // folder and refuse to rename or delete it, because either operation affects that artifact.
    db.move_artifact(ctx, &hidden.id, Some(&project_folder.id))
        .await
        .unwrap()
        .unwrap();
    assert!(
        db.list_artifact_folders_for(ctx, project_run)
            .await
            .unwrap()
            .iter()
            .all(|folder| folder.id != project_folder.id)
    );
    assert!(
        db.rename_artifact_folder_for(ctx, project_run, &project_folder.id, "No access")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        !db.delete_artifact_folder_for(ctx, project_run, &project_folder.id)
            .await
            .unwrap()
    );
    assert_eq!(
        db.artifact(ctx, ArtifactActor::Owner, &hidden.id)
            .await
            .unwrap()
            .unwrap()
            .folder,
        Some(project_folder.id.clone())
    );
    assert!(
        db.list_artifact_folders(ctx)
            .await
            .unwrap()
            .iter()
            .any(|folder| folder.id == global_folder.id)
    );
}

#[tokio::test]
async fn pin_folder_copy_and_delete() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, side) = (&test.db, &tenants.a);
    let ctx = &side.ctx;
    let helper = agent(db, side).await;
    let thread = chat(db, side, &helper).await;
    let mut made = new(ArtifactKind::Sheet, "a,b\n1,2");
    made.thread = Some(thread.id.clone());
    let actor = ArtifactActor::Owner;
    let (artifact, _) = db
        .create_artifact(ctx, actor, &made)
        .await
        .unwrap()
        .unwrap();

    let folder = db.create_artifact_folder(ctx, "Reports").await.unwrap();
    let moved = db
        .move_artifact(ctx, &artifact.id, Some(&folder.id))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(moved.folder.as_ref(), Some(&folder.id));
    assert!(matches!(
        db.move_artifact(
            ctx,
            &artifact.id,
            Some(&jian_store::ArtifactFolderId::new("afo_never"))
        )
        .await,
        Err(StoreError::InvalidWorkspace(_))
    ));
    assert!(
        db.pin_artifact(ctx, &artifact.id, true)
            .await
            .unwrap()
            .unwrap()
            .pinned
    );
    let renamed = db
        .rename_artifact(ctx, &artifact.id, "  Budget  ")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(renamed.title, "Budget");
    assert!(matches!(
        db.rename_artifact(ctx, &artifact.id, " ").await,
        Err(StoreError::InvalidWorkspace(_))
    ));

    let (copy, copied) = db
        .duplicate_artifact(ctx, &artifact.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!((copy.title.as_str(), copy.version), ("Budget (copy)", 1));
    assert_eq!(copied.content, "a,b\n1,2");
    assert!(
        !copy.pinned && copy.folder.is_none(),
        "a copy starts unfiled and unpinned"
    );

    // Deleting a folder leaves the artifact, unfiled.
    assert!(db.delete_artifact_folder(ctx, &folder.id).await.unwrap());
    let unfiled = db
        .artifact(ctx, actor, &artifact.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(unfiled.folder, None);

    // An artifact is deleted with its versions.
    let in_thread = ArtifactActor::Run {
        thread: &thread.id,
        agent: &helper.id,
    };
    assert!(db.delete_artifact(ctx, &copy.id).await.unwrap());
    assert_eq!(db.artifact(ctx, actor, &copy.id).await.unwrap(), None);
    assert_eq!(
        db.artifact_versions(ctx, in_thread, &copy.id)
            .await
            .unwrap(),
        None
    );
    assert!(db.delete_artifact(ctx, &artifact.id).await.is_ok());
    assert!(
        !db.delete_artifact(ctx, &artifact.id).await.unwrap(),
        "already gone"
    );
}

#[tokio::test]
async fn tenant_b_sees_and_changes_nothing_of_tenant_a() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    for (actor, victim) in tenants.crossings() {
        let helper = agent(db, victim).await;
        let thread = chat(db, victim, &helper).await;
        let run = ArtifactActor::Run {
            thread: &thread.id,
            agent: &helper.id,
        };
        let (artifact, _) = db
            .create_artifact(
                &victim.ctx,
                run,
                &new(ArtifactKind::Markdown, "secret plan"),
            )
            .await
            .unwrap()
            .unwrap();
        let folder = db
            .create_artifact_folder(&victim.ctx, "Private stuff")
            .await
            .unwrap();

        // The other tenant's admin, with the very ids of this one.
        let by = ArtifactActor::Owner;
        let ctx = &actor.ctx;
        let id = &artifact.id;
        assert_eq!(db.artifact(ctx, by, id).await.unwrap(), None);
        assert_eq!(db.artifact_version(ctx, by, id, None).await.unwrap(), None);
        assert_eq!(db.artifact_versions(ctx, by, id).await.unwrap(), None);
        assert_eq!(
            db.edit_artifact(ctx, by, id, &[edit("secret", "x")])
                .await
                .unwrap(),
            None
        );
        assert_eq!(db.save_artifact(ctx, id, "x", None).await.unwrap(), None);
        assert!(!db.delete_artifact(ctx, id).await.unwrap());
        assert!(
            db.list_artifacts(ctx, by, &ArtifactFilter::default(), None, 50)
                .await
                .unwrap()
                .items
                .iter()
                .all(|a| a.id != *id)
        );
        assert!(
            db.list_artifact_folders(ctx)
                .await
                .unwrap()
                .iter()
                .all(|f| f.id != folder.id)
        );
        assert_eq!(db.artifact_folder(ctx, &folder.id).await.unwrap(), None);
        assert!(!db.delete_artifact_folder(ctx, &folder.id).await.unwrap());
        // It cannot be made in the other tenant's thread either.
        let mut into = new(ArtifactKind::Markdown, "x");
        into.thread = Some(thread.id.clone());
        assert_eq!(db.create_artifact(ctx, by, &into).await.unwrap(), None);

        let still = db
            .artifact_version(&victim.ctx, run, id, None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!((still.version, still.content.as_str()), (1, "secret plan"));
        assert!(
            db.list_artifact_folders(&victim.ctx)
                .await
                .unwrap()
                .iter()
                .any(|f| f.id == folder.id)
        );
    }
}

async fn sees(db: &Database, ctx: &TenantCtx, actor: ArtifactActor<'_>, id: &ArtifactId) -> bool {
    db.artifact(ctx, actor, id).await.unwrap().is_some()
}
