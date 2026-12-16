/** Contracts used by Jian Cloud plugin and local account routes. */
import { z } from 'zod';

export const cloudPlugin = z.enum(['github', 'notion']);
export type CloudPlugin = z.infer<typeof cloudPlugin>;

const installation = z.object({ id: z.string(), login: z.string() });
const workspace = z.object({ workspaceId: z.string(), workspaceName: z.string().nullable() });
const state = z.enum(['pending', 'exchanging', 'ready', 'claimed', 'failed']);
export const cloudStart = z.object({
  id: z.guid(),
  expiresAt: z.iso.datetime(),
  authorizeUrl: z.url({ protocol: /^https$/ }),
  installUrl: z.url({ protocol: /^https$/ }).optional(),
});
export const cloudStatus = z.union([
  z.object({
    status: z.union([state, z.literal('install_required')]),
    installations: z.array(installation),
  }),
  z.object({ status: state, workspace: workspace.nullable() }),
]);
export const githubConnection = z.object({
  id: z.guid(),
  installationId: z.string(),
  login: z.string(),
});
export const notionConnection = workspace.extend({ id: z.guid() });
export const cloudConnection = z.union([githubConnection, notionConnection]);
export const cloudRepositories = z.object({
  items: z.array(z.object({ name: z.string(), private: z.boolean() })),
  nextPage: z.number().int().nullable(),
});
export const cloudPages = z.object({
  items: z.array(z.object({ id: z.guid(), title: z.string(), url: z.url().nullable() })),
  nextCursor: z.string().nullable(),
});

export const cloudLinkStart = z.object({
  id: z.guid(),
  code: z.string().regex(/^[A-F0-9]{8}$/),
  expiresAt: z.iso.datetime(),
  authorizeUrl: z.url({ protocol: /^https$/ }),
});
export const upstreamLinkStatus = z.discriminatedUnion('status', [
  z.object({ status: z.literal('connected'), login: z.string() }),
  z.object({ status: z.literal('pending') }),
]);
export const cloudLinkStatus = z.discriminatedUnion('status', [
  ...upstreamLinkStatus.options,
  z.object({ status: z.literal('disconnected') }),
  cloudLinkStart.extend({ status: z.literal('authorizing') }),
]);
export const cloudGatewayLink = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  draft: cloudLinkStart.optional(),
});
export type CloudGatewayLink = z.infer<typeof cloudGatewayLink>;
