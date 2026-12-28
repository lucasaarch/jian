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
  onArtifacts,
  onPlugins,
  onPulls,
  skillAt,
} from '../lib/navigation';
import { usePhone } from '../lib/phone';
import { useProfiles } from '../lib/query/profile';
import { useEventStream } from '../lib/query/stream';
import { useLastProfile } from '../lib/stores/last-profile';
import { useLayout, useSavedLayout } from '../lib/stores/layout';
import { useOnboarding } from '../lib/stores/onboarding';
import { usePageCovering } from '../lib/stores/screen';
import { type ThisMachine, ThisMachineProvider } from '../lib/this-machine';
import { useActions, useAdoptProfile, useProfileId } from '../lib/workspace';
import { usePathname, useRouter, useSearchParams } from '../platform/navigation';
import { AgentItemBar } from './agent-breadcrumbs';
import { AgentLearningScreen, AgentMemoriesScreen, AgentSkillsScreen } from './agent-items-screens';
import { AgentOverlays } from './agent-overlays';
import { AgentPicker } from './agent-picker';
import { ChatSearch } from './chat-search';
import { ChatSidebar } from './chat-sidebar';
import { ChatsLoading } from './chats-loading';
import { useAgentCommands } from './commands/agent-commands';
import { ChatCommands } from './commands/chat-commands';
import { CreateAgentDialog } from './create-agent-dialog';
import { ChannelsPage } from './customize/channels-page';
import { ContactsPage } from './customize/contacts-page';
import { ReadFailed } from './failed';
import { GatewayUpdate } from './gateway-update';
import { type Directory, DirectoryProvider, useDirectory } from './library/directory';
import { GlobalPage } from './library/global-page';
import { Onboarding } from './onboarding';
import { Farewell } from './onboarding/farewell';
import { StageHandoff } from './onboarding/handoff';
import { usePanelUsage } from './panel-usage';
import { PhoneBar } from './phone-bar';
import { SkillPage } from './plugins/skill-page';
import { PullsScreen } from './pulls/pulls-screen';
import { LoadingMark } from './reload';
import { SchedulesScreen } from './schedules/schedules-screen';
import { AgentDefaultsPage } from './settings/agent-defaults-page';
import { SubscriptionMeter } from './status/subscription-meter';
import { movedToPlugins, returnedConnector } from './web-addresses';
import { onRailPage, WorkspaceRail } from './workspace-rail';

/** How long the mark covers the window for a gateway that does not answer, in milliseconds. */
const LOADING_PATIENCE = 15_000;

/**
 * The app's one screen: the sidebar of an agent's conversations and the open one. Opened on no
 * agent, it goes to the last one used, or the first; with none, it offers to create one. On a
 * phone the sidebar and what it opens take turns, the sidebar first. `header` is what a host
 * draws over the sidebar's top — the web's bar; a native host draws its own title bar instead.
 * The page's own toolbar holds its actions, including the Inspector opener when the page offers it.
 */
export function ChatsApp({
  directory,
  thisMachine,
  header,
  threadTree,
  settingsOpen,
  onSettings,
  onLeaveSettings,
}: {
  /** The computer the panel runs on, for a host that can reach it. */
  directory?: Directory;
  thisMachine?: ThisMachine | undefined;
  header?: ReactNode;
  threadTree?: (profileId?: string, rows?: ReactNode, profiles?: Profile[]) => ReactNode;
  settingsOpen?: boolean;
  onSettings?: () => void;
  onLeaveSettings?: () => void;
}) {
  const [onboardingAgent, setOnboardingAgent] = useState<Profile>();
  const adopt = useAdoptProfile();
  const onboarding = useOnboarding();
  const profileId = useProfileId();
  const previous = useLastProfile((s) => s.profileId);
  const remember = useLastProfile((s) => s.remember);
  const read = useProfiles();
  const profiles = read.data;
  const known = profiles?.some((profile) => profile.id === profileId) ?? false;
  useEffect(() => {
    if (known && profileId) remember(profileId);
  }, [known, profileId, remember]);
  const pathname = usePathname();
  const search = useSearchParams();
  const phone = usePhone();
  const chatListHidden = useLayout((state) => state.chatList);
  // Something the sidebar opened: a chat, a new one, or a screen in the chat's place.
  const opened =
    /\/sessions\/[^/]+/.test(pathname) ||
    search.has('new') ||
    onPulls(pathname) ||
    onArtifacts(pathname) ||
    onPlugins(pathname) ||
    Boolean(agentItemsAt(pathname));
  const global = /^\/(artifacts|plugins)(\/|$)/.test(pathname);
  const lastAgent = profiles?.find((profile) => profile.id === previous)?.id ?? profiles?.[0]?.id;
  // Workspace pages have no agent in the URL, but the thread tree stays on the same agent.
  const sidebarAgent = known ? profileId : global ? lastAgent : undefined;
  const loading = !profiles || (profiles.length > 0 && !sidebarAgent);
  const sidebar = phone ? known && !opened : !chatListHidden || global || onRailPage(pathname);
  const main = !phone || !sidebar;
  useSavedLayout();
  useEventStream(sidebarAgent);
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
    !global &&
    profiles !== undefined &&
    (onboarding.requested ||
      Boolean(onboardingAgent) ||
      (!onboarding.completed && profiles.length === 0));
  // Not known yet, with nothing kept from before. A failed read leaves it to the app, which says
  // so; a gateway that never answers does too in time, as the mark covers the way to another.
  const [patient, setPatient] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setPatient(false), LOADING_PATIENCE);
    return () => clearTimeout(timer);
  }, []);
  const booting = !global && !profiles && !read.isError && patient;
  const departed = global ? undefined : onboarding.departed;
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
            />
          ) : null
        }
      >
        {/* Clip, not hidden: an app never scrolls as a whole, by the wheel, focus or script. On a
            phone with the keyboard open it follows the part of the screen left (kit.css). */}
        <div
          data-app-shell
          data-sidebar-collapsed={
            chatListHidden && !global && !onRailPage(pathname) ? '' : undefined
          }
          className="relative flex h-(--app-height) overflow-clip"
        >
          {(!phone || sidebar) && header}
          <ReadFailed>
            {!phone && sidebar && (
              <WorkspaceRail
                profileId={sidebarAgent ?? lastAgent}
                footer={<SubscriptionMeter />}
                settingsOpen={settingsOpen}
                onSettings={onSettings}
                onLeaveSettings={onLeaveSettings}
              />
            )}
            {/* Under a page over the whole app, kept as they are but out of the keyboard's and a
                screen reader's way, as what a dialog covers is. */}
            <div className="contents" inert={covered}>
              {sidebar && (
                <ChatSidebar
                  {...(sidebarAgent ? { profileId: sidebarAgent } : {})}
                  loading={loading}
                  threadTree={threadTree}
                  forceVisible={global || onRailPage(pathname)}
                  footer={threadTree ? undefined : <AgentPicker createAgent={createAgent} />}
                />
              )}
              {main && (
                <div data-app-main className="min-w-0 flex-1">
                  <DirectoryProvider directory={directory}>
                    {global ? (
                      <GlobalPage phone={phone} />
                    ) : (
                      <Chats phone={phone} createAgent={createAgent} />
                    )}
                  </DirectoryProvider>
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
      <CreateAgentDialog
        open={creating}
        cancel={onboarding.cancelCreating}
        created={finishOnboarding}
      />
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
  const { active } = useDirectory();
  useEffect(() => {
    const params = new URLSearchParams(search);
    const connector = connectorAt(pathname) ?? returnedConnector(params);
    if (movedToPlugins(pathname) || connector) {
      router.replace(
        (connector
          ? `/plugins/${encodeURIComponent(connector)}/${encodeURIComponent(active)}`
          : '/plugins') + (search ? `?${search}` : ''),
      );
      return;
    }
    if (onArtifacts(pathname)) {
      const id = params.get('artifact');
      router.replace(
        id ? `/artifacts/${encodeURIComponent(active)}/${encodeURIComponent(id)}` : '/artifacts',
      );
      return;
    }
    if (onPlugins(pathname) && profileId) {
      const skill = skillAt(pathname);
      router.replace(
        skill
          ? agentPath(profileId, `skills/${encodeURIComponent(skill)}`)
          : params.get('tab') === 'skills'
            ? agentPath(profileId, 'skills')
            : '/plugins',
      );
      return;
    }
    if (!profiles?.length || known) return;
    const next = profiles.find((profile) => profile.id === last) ?? profiles[0];
    if (next) router.replace(agentPath(next.id, 'sessions'));
  }, [profiles, known, last, router, pathname, search, active, profileId]);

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
  // Schedules, Artifacts, pull requests and Plugins take the chat's
  // place, as a chat would; the sidebar stays beside them.
  const pathname = usePathname();
  // Under Plugins, one skill has a page of its own, by its name, and one connector by its id.
  const items = agentItemsAt(pathname);
  const authored = agentSkillAt(pathname);
  const skill = skillAt(pathname);

  return (
    <main className={`flex h-full flex-col overflow-hidden ${items ? 'relative' : ''}`}>
      {!phone && items && <AgentItemBar page={items} />}
      <ChatNotices profileId={profileId} />
      {phone && <PhoneBar profileId={profileId} />}
      <div className="min-h-0 flex-1">
        {items === 'defaults' ? (
          <AgentDefaultsPage key={profileId} profileId={profileId} />
        ) : items === 'channels' ? (
          <ChannelsPage key={profileId} />
        ) : items === 'contacts' ? (
          <ContactsPage key={profileId} />
        ) : items === 'learning' ? (
          <AgentLearningScreen />
        ) : items === 'memories' ? (
          <AgentMemoriesScreen key={profileId} profileId={profileId} />
        ) : authored !== undefined ? (
          <SkillPage key={`${profileId}:${authored}`} name={authored} fromAgent />
        ) : items === 'skills' ? (
          <AgentSkillsScreen key={profileId} />
        ) : items === 'schedules' ? (
          <SchedulesScreen key={profileId} profileId={profileId} />
        ) : onPulls(pathname) ? (
          <PullsScreen profileId={profileId} />
        ) : skill !== undefined ? (
          // By name, so the next skill opened starts on its overview, not mid-edit of the last.
          <SkillPage key={skill} name={skill} />
        ) : (
          <Sessions {...actions} />
        )}
      </div>
      <ChatSearch profileId={profileId} />
      <ChatCommands profileId={profileId} />
    </main>
  );
}
