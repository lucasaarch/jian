export const liveVoiceSkill = {
  name: 'live-voice',
  description:
    'Explain how to start, use, or troubleshoot a live voice session in the Jian desktop chat.',
  instructions: [
    'Use Start live voice in the Jian desktop chat toolbar next to the globe button. Set an active OpenAI, xAI, or Google API account under Defaults → AI tools → Live call account. Choose the voice and language for that account in the same setting. Agent defaults can override the call settings. Choose when calling asks for an account when you start a call. Off disables live calls. Grok uses the same account voice catalog for calls and replies.',
    'Jian uses the selected chat model for delegated work and the selected Live provider for audio. During a session, the agent can use the same memories, skills, and connected tools available to it in chat. Ask it to delegate skill management or coding work to that model when the corresponding tools are available.',
    'Allow microphone access when prompted. The bars pulse while the call connects and show microphone activity once connected. The call asks the agent to greet first with its configured name and language. Use Mute microphone to pause your input while staying in the call. Use End live call to hang up and cancel pending delegated work.',
    'The call stays with the agent it started with while you navigate, and its controls stay at the top of the window. End the current call before starting another one.',
    'Jian keeps the call transcript in the conversation context. The Call ended bubble shows the duration, indicates when the selected text model is generating a summary, and displays the summary when it is ready.',
    'To send a voice note, use Record a voice note in the composer. Stop recording to add the note to the draft, then send it as a message.',
  ].join('\n\n'),
};
