import atlassian from '../../assets/plugin-logos/atlassian.svg';
import canva from '../../assets/plugin-logos/canva.svg';
import clickup from '../../assets/plugin-logos/clickup.svg';
import composio from '../../assets/plugin-logos/composio.svg';
import elevenlabs from '../../assets/plugin-logos/elevenlabs.svg';
import figma from '../../assets/plugin-logos/figma.svg';
import github from '../../assets/plugin-logos/github.svg';
import heygen from '../../assets/plugin-logos/heygen.svg';
import higgsfield from '../../assets/plugin-logos/higgsfield.svg';
import hostingerMail from '../../assets/plugin-logos/hostinger-mail.svg';
import icloudCalendar from '../../assets/plugin-logos/icloud-calendar.png';
import icloudMail from '../../assets/plugin-logos/icloud-mail.png';
import linear from '../../assets/plugin-logos/linear.svg';
import mcp from '../../assets/plugin-logos/mcp.svg';
import notion from '../../assets/plugin-logos/notion.svg';
import outlookCalendar from '../../assets/plugin-logos/outlook_calendar.svg';
import outlookEmail from '../../assets/plugin-logos/outlook_email.svg';
import railway from '../../assets/plugin-logos/railway.svg';
import shopify from '../../assets/plugin-logos/shopify.svg';
import slack from '../../assets/plugin-logos/slack.svg';
import superpowers from '../../assets/plugin-logos/superpowers.svg';
import teams from '../../assets/plugin-logos/teams.svg';
import vercel from '../../assets/plugin-logos/vercel.svg';
import x from '../../assets/plugin-logos/x.svg';

/** Asset URLs from the desktop bundle, keyed by the plugin IDs defined in the gateway. */
export const officialPluginLogos = new Map<
  string,
  { src: string; monochrome?: true; fullBleed?: true; invertOnDark?: true }
>([
  ['atlassian', { src: atlassian }],
  ['canva', { src: canva }],
  ['clickup', { src: clickup }],
  ['composio', { src: composio, monochrome: true }],
  ['elevenlabs', { src: elevenlabs, monochrome: true }],
  ['figma', { src: figma }],
  ['github', { src: github, monochrome: true }],
  ['heygen', { src: heygen, invertOnDark: true }],
  ['higgsfield', { src: higgsfield, fullBleed: true }],
  ['hostinger-mail', { src: hostingerMail, monochrome: true }],
  ['icloud-calendar', { src: icloudCalendar, fullBleed: true }],
  ['icloud-mail', { src: icloudMail, fullBleed: true }],
  ['linear', { src: linear, monochrome: true }],
  ['mcp', { src: mcp, monochrome: true }],
  ['notion', { src: notion }],
  ['outlook_calendar', { src: outlookCalendar }],
  ['outlook_email', { src: outlookEmail }],
  ['railway', { src: railway, monochrome: true }],
  ['shopify', { src: shopify }],
  ['slack', { src: slack }],
  ['superpowers', { src: superpowers, monochrome: true }],
  ['teams', { src: teams }],
  ['vercel', { src: vercel, monochrome: true }],
  ['x', { src: x, monochrome: true }],
]);
