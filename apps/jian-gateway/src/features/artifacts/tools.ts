/** Agent tools for creating visual artifacts and appending revisions in the current conversation. */
import { defineTool } from '#gateway/features/runtime/tools.js';
import {
  createArtifactSchema,
  deleteArtifactSchema,
  listArtifactsSchema,
  renameArtifactSchema,
  reviseArtifactSchema,
  setArtifactVisibilitySchema,
} from './protocol.js';
import {
  createConversationArtifact,
  deleteConversationArtifact,
  listConversationArtifacts,
  renameConversationArtifact,
  reviseConversationArtifact,
  setConversationArtifactVisibility,
} from './storage.js';

export const artifactTools = [
  defineTool(
    'list_artifacts',
    'List the artifacts in the current conversation, including their IDs, titles, types, versions, and visibility. Use this to find the artifact before renaming, changing visibility, or deleting it.',
    listArtifactsSchema,
    false,
    (context) => listConversationArtifacts(context),
  ),
  defineTool(
    'create_artifact',
    'Create a visual artifact for the current conversation. Use HTML for a complete page, React for an interactive component, Markdown for a document, SVG for a vector image, or Mermaid for a diagram. Provide the complete source; artifacts are kept with their conversation and versioned.',
    createArtifactSchema,
    false,
    (context, input) => createConversationArtifact(context, input),
  ),
  defineTool(
    'update_artifact',
    'Create a new version of an artifact from this conversation. Pass the artifactId returned by create_artifact and the complete replacement source; prior versions remain available.',
    reviseArtifactSchema,
    false,
    (context, input) => reviseConversationArtifact(context, input),
  ),
  defineTool(
    'rename_artifact',
    'Rename an artifact in the current conversation without creating a new source version. Use list_artifacts to find its artifactId when needed.',
    renameArtifactSchema,
    false,
    (context, input) => renameConversationArtifact(context, input),
  ),
  defineTool(
    'set_artifact_visibility',
    'Make an artifact public or private. Public artifacts are accessible to anyone with the share link, and making an artifact private revokes its current link. Use this only when the user explicitly asks to change its visibility.',
    setArtifactVisibilitySchema,
    true,
    async (context, input) =>
      (await setConversationArtifactVisibility(context, input.artifactId, input.visibility)) ?? {
        error: 'The artifact was not found in this conversation.',
      },
  ),
  defineTool(
    'delete_artifact',
    'Permanently delete an artifact and all of its saved versions from the current conversation. Use this only when the user explicitly asks to delete that artifact.',
    deleteArtifactSchema,
    true,
    (context, { artifactId }) => deleteConversationArtifact(context, artifactId),
  ),
];
