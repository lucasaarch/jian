'use client';

import { type ReactNode, Suspense, useCallback, useEffect, useState } from 'react';
import { ChatNotices } from '../components/notifications/chat-notices';
import { Sessions } from '../components/sessions';
import { Action } from '../kit';
import type { Profile } from '../lib/api';
import {
  agentItemsAt,
  agentPath,
  agentSkillAt,
  connectorAt,
  connectorPath,
  onArtifacts,
  onPlugins,
  onPulls,
  onSchedules,
  pluginsPath,
  skillAt,
} from '../lib/navigation';
import { usePhone } from '../lib/phone';
import { useProfiles } from '../lib/query/profile';
import { useEventStream } from '../lib/query/stream';
import { useLastProfile } from '../lib/stores/last-profile';
import { useSavedLayout } from '../lib/stores/layout';
import { useOnboarding } from '../lib/stores/onboarding';
import { usePageCovering } from '../lib/stores/screen';
import { type ThisMachine, ThisMachineProvider } from '../lib/this-machine';
import { useActions, useAdoptProfile, useProfileId } from '../lib/workspace';
import { usePathname, useRouter, useSearchParams } from '../platform/navigation';
import { AgentMemoriesScreen, AgentSkillsScreen } from './agent-items-screens';
import { AgentOverlays } from './agent-overlays';
import { AgentPicker } from './agent-picker';
import { ArtifactsScreen } from './artifacts/artifacts-screen';
import { ChatSearch } from './chat-search';
import { ChatSidebar } from './chat-sidebar';
import { ChatsLoading } from './chats-loading';
import { useAgentCommands } from './commands/agent-commands';
import { ChatCommands } from './commands/chat-commands';
import { ReadFailed } from './failed';
import { GatewayUpdate } from './gateway-update';
import { Onboarding } from './onboarding';
import { Farewell } from './onboarding/farewell';
import { StageHandoff } from './onboarding/handoff';
import { usePanelUsage } from './panel-usage';
import { PhoneBar } from './phone-bar';
import { ConnectorPage } from './plugins/connector-page';
import { PluginsScreen } from './plugins/plugins-screen';
import { SkillPage } from './plugins/skill-page';
import { PullsScreen } from './pulls/pulls-screen';
import { LoadingMark } from './reload';
import { SchedulesScreen } from './schedules/schedules-screen';
import { movedToPlugins, returnedConnector } from './web-addresses';
import { onRailPage, WorkspaceRail } from './workspace-rail';

/** How long the mark covers the window for a gateway that does not answer, in milliseconds. */
const LOADING_PATIENCE = 15_000;

/**
 * The app's one screen: the sidebar of an agent's conversations and the open one. Opened on no
 * agent, it goes to the last one used, or the first; with none, it offers to create one. On a
 * phone the sidebar and what it opens take turns, the sidebar first. `header` is what a host
 * draws over the sidebar's top — the web's bar; a native host draws its own title bar instead.
 * `corner` is what it draws at the window's top right, over the conversation, as the web's way to
 * open the Inspector; a phone has none, the Inspector there being a sheet over the chat.
 */
export function ChatsApp({
  thisMachine,
  header,
  corner,
  threadTree,
}: {
  /** The computer the panel runs on, for a host that can reach it. */
  thisMachine?: ThisMachine | undefined;
  header?: ReactNode;
  corner?: ReactNode;
  threadTree?: (profileId?: string, rows?: ReactNode, profiles?: Profile[]) => ReactNode;
}) {
  const [onboardingAgent, setOnboardingAgent] = useState<Profile>();
  const adopt = useAdoptProfile();
  const onboarding = useOnboarding();
  const profileId = useProfileId();
  const read = useProfiles();
  const profiles = read.data;
  const known = profiles?.some((profile) => profile.id === profileId) ?? false;
  // Until an agent is open there is nothing to list, unless there is no agent at all.
  const loading = !profiles || (profiles.length > 0 && !known);
  const pathname = usePathname();
  const search = useSearchParams();
  const phone = usePhone();
  // Something the sidebar opened: a chat, a new one, or a screen in the chat's place.
  const opened =
    /\/sessions\/[^/]+/.test(pathname) ||
    search.has('new') ||
    onSchedules(pathname) ||
    onPulls(pathname) ||
    onArtifacts(pathname) ||
    onPlugins(pathname) ||
    Boolean(agentItemsAt(pathname));
  const sidebar = phone ? known && !opened : !onRailPage(pathname);
  const main = !phone || !sidebar;
  useSavedLayout();
  const finishOnboarding = useCallback(
    (profile: Profile) => {
      adopt(profile, 'sessions?new&arriving');
      setOnboardingAgent(undefined);
      onboarding.finish();
    },
    [adopt, onboarding.finish],
  );

  const creating = onboarding.creating;
  const onboardingUp =
    profiles !== undefined &&
    (creating ||
      onboarding.requested ||
      Boolean(onboardingAgent) ||
      (!onboarding.completed && profiles.length === 0));
  // Not known yet, with nothing kept from before. A failed read leaves it to the app, which says
  // so; a gateway that never answers does too in time, as the mark covers the way to another.
  const [patient, setPatient] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setPatient(false), LOADING_PATIENCE);
    return () => clearTimeout(timer);
  }, []);
  const booting = !profiles && !read.isError && patient;
  const departed = onboarding.departed;
  const staged = onboardingUp || booting || Boolean(departed);
  const setShowing = onboarding.setShowing;
  const createAgent = onboarding.create;
  const covered = usePageCovering();
  usePanelUsage();
  useAgentCommands({
    profiles: staged ? undefined : profiles,
    current: profiles?.find((profile) => profile.id === profileId),
    createAgent,
  });
  // A host hides its own chrome — title bar buttons, status bar — while a stage is up.
  useEffect(() => {
    setShowing(staged);
    return () => setShowing(false);
  }, [staged, setShowing]);

  return (
    <ThisMachineProvider value={thisMachine}>
      <StageHandoff
        welcome={
          departed ? (
            <Farewell agent={departed} done={onboarding.seenOff} />
          ) : booting ? (
            <LoadingMark label="Loading agents" />
          ) : onboardingUp ? (
            <Onboarding
              saved={onboardingAgent}
              onCreated={setOnboardingAgent}
              finish={finishOnboarding}
              creating={creating}
              cancel={onboarding.cancelCreating}
            />
          ) : null
        }
      >
        {/* Clip, not hidden: an app never scrolls as a whole, by the wheel, focus or script. On a
            phone with the keyboard open it follows the part of the screen left (kit.css). */}
        <div data-app-shell className="relative flex h-(--app-height) overflow-clip">
          {(!phone || sidebar) && header}
          {!phone && corner}
          <ReadFailed>
            {/* Under a page over the whole app, kept as they are but out of the keyboard's and a
                screen reader's way, as what a dialog covers is. */}
            <div className="contents" inert={covered}>
              {!phone && <WorkspaceRail profileId={known ? profileId : undefined} />}
              {sidebar && (
                <ChatSidebar
                  {...(profileId && known ? { profileId } : {})}
                  loading={loading}
                  threadTree={threadTree}
                  footer={threadTree ? undefined : <AgentPicker createAgent={createAgent} />}
                />
              )}
              {main && (
                <div data-app-main className="min-w-0 flex-1">
                  <Chats phone={phone} createAgent={createAgent} />
                </div>
              )}
            </div>
            {/* Beside both: on a phone the sidebar opens them with no conversation on screen. */}
            {profileId && known && (
              <Suspense fallback={null}>
                <AgentOverlays profileId={profileId} />
              </Suspense>
            )}
            {/* Opened from Settings too, which covers all of this but keeps it mounted. */}
            <GatewayUpdate />
          </ReadFailed>
        </div>
      </StageHandoff>
    </ThisMachineProvider>
  );
}

function Chats({ phone, createAgent }: { phone: boolean; createAgent: () => void }) {
  const profiles = useProfiles().data;
  const profileId = useProfileId();
  const last = useLastProfile((state) => state.profileId);
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const known = profiles?.some((profile) => profile.id === profileId) ?? false;

  useEffect(() => {
    if (!profiles?.length || known) return;
    const next = profiles.find((profile) => profile.id === last) ?? profiles[0];
    if (!next) return;
    // Apps and MCP servers left Settings for Plugins. Their old addresses name no agent, and
    // GitHub and X still send the owner back to them with the outcome in the query, which goes
    // along to that connector's own page, to be said there.
    if (movedToPlugins(pathname)) {
      const returned = returnedConnector(new URLSearchParams(search));
      const place = returned ? connectorPath(next.id, returned) : pluginsPath(next.id);
      router.replace(`${place}${search ? `?${search}` : ''}`);
    } else router.replace(agentPath(next.id, 'sessions'));
  }, [profiles, known, last, router, pathname, search]);

  if (!profiles) return <ChatsLoading label="Loading agents" />;
  if (!profiles.length)
    return (
      <main className="grid h-full place-content-center justify-items-center gap-4 px-6 text-center">
        <h1 className="text-xl font-semibold">A place for your next agent</h1>
        <Action tone="primary" onClick={createAgent}>
          Create an agent
        </Action>
      </main>
    );

  // Between the agents arriving and the address naming one of them, as it is about to.
  if (!profileId || !known) return <ChatsLoading />;

  return (
    <Suspense fallback={<ChatsLoading />}>
      <AgentChats key={profileId} profileId={profileId} phone={phone} />
    </Suspense>
  );
}

function AgentChats({ profileId, phone }: { profileId: string; phone: boolean }) {
  const actions = useActions();
  const remember = useLastProfile((state) => state.remember);
  // Schedules, Artifacts, pull requests and Plugins take the chat's
  // place, as a chat would; the sidebar stays beside them.
  const pathname = usePathname();
  // Under Plugins, one skill has a page of its own, by its name, and one connector by its id.
  const items = agentItemsAt(pathname);
  const authored = agentSkillAt(pathname);
  const skill = skillAt(pathname);
  const connector = connectorAt(pathname);
  useEventStream(profileId);
  useEffect(() => remember(profileId), [profileId, remember]);

  return (
    <main className="flex h-full flex-col overflow-hidden">
      <ChatNotices profileId={profileId} />
      {phone && <PhoneBar profileId={profileId} />}
      <div className="min-h-0 flex-1">
        {items === 'memories' ? (
          <AgentMemoriesScreen key={profileId} profileId={profileId} />
        ) : authored !== undefined ? (
          <SkillPage key={`${profileId}:${authored}`} name={authored} fromAgent />
        ) : items === 'skills' ? (
          <AgentSkillsScreen key={profileId} />
        ) : onSchedules(pathname) ? (
          <SchedulesScreen profileId={profileId} />
        ) : onPulls(pathname) ? (
          <PullsScreen profileId={profileId} />
        ) : onArtifacts(pathname) ? (
          <ArtifactsScreen profileId={profileId} />
        ) : skill !== undefined ? (
          // By name, so the next skill opened starts on its overview, not mid-edit of the last.
          <SkillPage key={skill} name={skill} />
        ) : connector !== undefined ? (
          // By id, so the next connector opened starts as it reads, not mid-edit of the last.
          <ConnectorPage key={connector} id={connector} />
        ) : onPlugins(pathname) ? (
          <PluginsScreen />
        ) : (
          <Sessions {...actions} />
        )}
      </div>
      <ChatSearch profileId={profileId} />
      <ChatCommands profileId={profileId} />
    </main>
  );
}
