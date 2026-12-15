export const liveVoiceSkill = {
  name: 'live-voice',
  description:
    'Use when setting up, starting, or troubleshooting a live voice call in Jian desktop chat.',
  instructions: `# Use live voice in Jian

## Set up the call

Open an agent’s desktop chat. In **Defaults → AI tools → Live call account**, choose an active OpenAI, xAI, or Google API account, then choose its voice and language. Agent defaults can override that setting. **Choose when calling** lets you select an account at the start; **Off** disables calls. Grok shares the account’s voice catalog between calls and spoken replies.

Select a chat model for the conversation as well: the live provider handles audio, while the selected chat model handles delegated work. Memories, skills, and connected tools are available only when the agent has access to them; a live call does not add permissions.

## Start, speak, and end

1. Select **Start live voice** in the chat toolbar and grant microphone permission if prompted.
2. Wait for the call to connect. The bars pulse during connection and show microphone activity once connected. The agent is prompted to greet first.
3. Use **Mute microphone** to pause your input without ending the call. Navigating elsewhere does not move the call to a different agent; the controls remain at the top of the window.
4. Select **End live call** to hang up and cancel pending delegated work. The conversation keeps the transcript in context, and the **Call ended** bubble shows duration and the summary when the chat model finishes it.

While connected, type or attach an image, PDF, or plain text file in the call's chat and select **Send**. The voice session answers aloud and the message stays in the conversation. Gemini 4 Live can handle a small JPEG or PNG directly. When the voice provider needs help with an attachment, the chat model analyzes it and returns the result to the voice session. The message shows **Sent to the chat model for analysis** for that handoff. Review the conversation afterward for the attachment and call recap.

## Troubleshoot by symptom

- **Start is unavailable:** check the effective agent default, whether a supported account is active, and whether a call or a voice note is already in progress.
- **Connected but cannot speak:** check mute and the operating system’s microphone permission and input choice. If the call never connects, note the selected provider and error rather than repeatedly restarting.
- **The agent cannot complete a delegated task:** verify that the chat model and required skill or tool are available in that conversation. For project-file requests, check that the chat agent has coding tools for the conversation’s selected workspace.

Use **Record a voice note** in the composer for an asynchronous recording instead. Stop to attach it to the draft, then send it. To inspect a recording already saved in the conversation, use the conversation-files skill when its tools are available.`,
};
