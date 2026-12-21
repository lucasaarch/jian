export interface ArtifactFocusDetail {
  gatewayId: string;
  agentId: string;
  conversationId: string;
  artifactId: string;
}

const artifactFocusEvent = 'jian:artifact-focus';

export function onArtifactFocus(listener: (detail: ArtifactFocusDetail) => void) {
  const handle = (event: Event) => {
    listener((event as CustomEvent<ArtifactFocusDetail>).detail);
  };
  window.addEventListener(artifactFocusEvent, handle);
  return () => window.removeEventListener(artifactFocusEvent, handle);
}

export function focusConversationArtifacts(detail: ArtifactFocusDetail) {
  window.dispatchEvent(new CustomEvent(artifactFocusEvent, { detail }));
}
